import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addSignedAllocation, allocationDigest, getSignedAllocations, precheckAllocation, removeSignedAllocation, recoverAllocationSigner, getInstructions, summarize, type Address, type Hex, type Hex32, type Instruction } from "@remitweft/core";
import { CAST_OPTIONS, parse } from "../args.js";
import { castSignTypedData, signerFlags } from "../castcmd.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { AmountError, formatQusdc, parseQusdc } from "../amount.js";
import { allocationMessageFor, parseAllocationRequest, signedAllocationFrom, typedDataFor } from "../allocation.js";
import { explainReject } from "../explain.js";
import { checksum, shortAddr, shortTx } from "../format.js";
import { invoiceLabels, pickInvoice, resolveKnownEvent } from "../resolve.js";
import { clean, hex, pathArg } from "../shell.js";
import { hint, loadSound, openWorkspace, registryLabel, registryNote } from "../guard.js";
import { writeTextAtomic, writeWorkspace } from "../workspace.js";

export const ALLOCATE_USAGE = `remitweft allocate request (--invoice <endToEndId> | --invoice-key <0x…32 bytes>) --event <txHash>:<logIndex> --amount <QUSDC> [--out req.json]
                           [--msg-id <id>] [--pmt-inf-id <id>] [--account <keystore> | --cast-signer "<cast flags>"]
remitweft allocate add --request req.json --digest <0x 32-byte hex> --signature <0x 65-byte hex> [--signer <addr>]
remitweft allocate remove (--invoice <endToEndId> | --invoice-key <0x…32 bytes>) --event <txHash>[:<logIndex>] [--msg-id <id>] [--pmt-inf-id <id>]

A transfer with no reference can only settle an invoice if an authorized signer says so. \`request\` checks the
caps first (plain rejection if it cannot work), then writes the EIP-712 typed data (exactly what eth_signTypedData_v4
and \`cast wallet sign --data\` take), prints what it says in words together with its DIGEST, and prints the signing
command with the typed data INLINE (what is signed is the text printed, not a file that could be swapped).
Signing moves no money and costs no gas.
\`add\` turns the returned signature into a SIGNER allocation, re-checked by the engine. It requires the digest
\`request\` printed (--digest) and recomputes it from the request file: a file that was changed since is refused.
\`remove\` withdraws a signed allocation from the draft (for example one that status shows as displaced because the
payment carries another invoice's reference). Only signed allocations can be withdrawn: a CHAIN reference is derived
from the payment's own calldata. A report that is already anchored is unaffected; the next one will not contain it.`;

const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;

export async function allocate(args: string[], ctx: Ctx): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === "--help" || sub === "help") {
    ctx.say(ALLOCATE_USAGE);
    return sub === undefined ? 2 : 0;
  }
  if (sub === "request") return request(args.slice(1), ctx);
  if (sub === "add") return add(args.slice(1), ctx);
  if (sub === "remove") return remove(args.slice(1), ctx);
  throw new UsageError(`unknown allocate command "${sub}" (try: allocate request, allocate add, allocate remove)`);
}

async function request(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(
    args,
    { ...CAST_OPTIONS, invoice: { type: "string" }, "invoice-key": { type: "string" }, event: { type: "string" }, amount: { type: "string" }, out: { type: "string" }, "msg-id": { type: "string" }, "pmt-inf-id": { type: "string" } },
    { min: 0, max: 0, names: "" },
  );
  if (values.help) {
    ctx.say(ALLOCATE_USAGE);
    return 0;
  }
  for (const k of ["event", "amount"] as const) if (values[k] === undefined) throw new UsageError(`--${k} is required`);
  const { state } = await loadSound(ctx, "allocate request", null);
  const ins = pickInvoice(state, values);
  const ev = resolveKnownEvent(state, values.event);
  let amount: bigint;
  try {
    amount = parseQusdc(values.amount, { what: "--amount" });
  } catch (e) {
    if (e instanceof AmountError) throw new CliError(e.message, { code: "bad_amount" });
    throw e;
  }

  const m = allocationMessageFor(state, ins, ev, amount);
  // the engine's own pre-signature check: every rule addSignedAllocation applies except the signature itself
  const dry = precheckAllocation(state, { invoiceKey: ins.invoiceKey, txHash: ev.txHash, logIndex: ev.logIndex, amount });
  if (!dry.ok) throw new CliError(`cannot allocate: ${explainReject(dry.code, dry.detail, { state, invoice: ins, event: ev, amount })} [${dry.code}]`, { code: dry.code });
  if (dry.duplicate) throw new CliError("that exact allocation is already signed and recorded; nothing to do.", { code: "duplicate_ignored" });

  const typed = typedDataFor(state.cfg.verifier, m);
  const out = (values.out as string | undefined) ?? "allocation-request.json";
  // build (and so validate) every printed command BEFORE anything is written
  const digest = allocationDigest(state.cfg.verifier, m);
  const signCmd = castSignTypedData(JSON.stringify(typed), signerFlags({ castSigner: values["cast-signer"], account: values.account }));
  const addCmd = hint(ctx, `remitweft allocate add --request ${pathArg(out)} --digest ${hex(digest, 32, "the digest")} --signature <the 0x… printed above>`);
  writeTextAtomic(resolve(ctx.deps.cwd, out), JSON.stringify(typed, null, 2) + "\n");

  const label = invoiceLabels(state).get(ins.invoiceKey) ?? clean(ins.endToEndId);
  const view = summarize(state);
  const iv = view.invoices.find((i) => i.invoiceKey === ins.invoiceKey);
  const evv = view.events.find((e) => e.txHash === ev.txHash && e.logIndex === ev.logIndex);
  const after = BigInt(iv?.allocated ?? "0") + amount >= BigInt(ins.amount) ? "settled" : "partial";
  if (ctx.json) {
    ctx.emit({
      ok: true, file: resolve(ctx.deps.cwd, out), invoice: label, event: `${ev.txHash}:${ev.logIndex}`, amount: amount.toString(), invoiceAfter: after, digest, signers: state.cfg.ledger.signers,
      verifier: state.cfg.verifier, verifierPinned: registryNote(ctx, state.cfg).pinned, verifierNote: registryNote(ctx, state.cfg).text, signCommand: signCmd, addCommand: addCmd, typedData: typed,
    });
    return 0;
  }
  ctx.say(`Allocation request written: ${clean(out)}`);
  ctx.say(`  allocate  ${formatQusdc(amount)} QUSDC of transfer ${shortTx(ev.txHash, ev.logIndex)}${evv ? ` (${shortAddr(evv.from)} -> ${shortAddr(evv.to)}, ${formatQusdc(evv.value)} moved, ${formatQusdc(evv.remaining)} unallocated)` : ""}`);
  ctx.say(`  to        ${label} (${clean(ins.creditorName)}, due ${formatQusdc(ins.amount)}); it would be ${after}`);
  ctx.say(`  binds     ledger ${state.cfg.ledger.id}, chain 1990, verifier ${registryLabel(ctx, state.cfg)}`);
  ctx.say(`  digest    ${digest}   (what the signer signs; \`allocate add\` will not accept a request that does not hash to this)`);
  ctx.say(`Sign it with an authorized signer (${state.cfg.ledger.signers.map(checksum).join(", ")}). The typed data is inline in the command, so what is signed is exactly the request above. Signing moves no money and costs no gas:`);
  ctx.say(`  ${signCmd}`);
  ctx.say(`Then: ${addCmd}`);
  return 0;
}

async function add(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, { request: { type: "string" }, digest: { type: "string" }, signature: { type: "string" }, signer: { type: "string" } }, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(ALLOCATE_USAGE);
    return 0;
  }
  for (const k of ["request", "digest", "signature"] as const) if (values[k] === undefined) throw new UsageError(k === "digest" ? "--digest is required: the digest `allocate request` printed (it proves the request file is the one you were shown)" : `--${k} is required`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(values.digest)) throw new UsageError("--digest must be 0x followed by 64 hex digits (the digest `allocate request` printed)");
  const sigText = (values.signature as string).trim();
  if (!SIGNATURE.test(sigText)) throw new CliError("the signature must be 65 bytes of hex (0x followed by 130 hex digits), as printed by `cast wallet sign`.", { code: "bad_signature" });
  const signature = sigText.toLowerCase() as Hex;

  const state = openWorkspace(ctx, null);
  const file = resolve(ctx.deps.cwd, values.request);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new CliError(`cannot read the request file ${file}: ${(e as NodeJS.ErrnoException).code ?? "not valid JSON"}`, { code: "unreadable" });
  }
  const m = parseAllocationRequest(json, state);
  const digest = allocationDigest(state.cfg.verifier, m);
  if (digest.toLowerCase() !== (values.digest as string).toLowerCase()) {
    throw new CliError(
      `the request file is not the request you were shown: it hashes to ${digest}, but the digest \`allocate request\` printed (and you passed) is ${(values.digest as string).toLowerCase()}. The file was changed after it was written, so nothing was recorded. Run \`allocate request\` again.`,
      { code: "request_changed" },
    );
  }

  let signer: Address;
  if (values.signer !== undefined) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(values.signer)) throw new CliError("--signer must be an address", { code: "bad_address" });
    signer = (values.signer as string).toLowerCase() as Address;
  } else {
    try {
      signer = await recoverAllocationSigner(state.cfg.verifier, m, signature);
    } catch {
      throw new CliError("the signature is malformed: no signer can be recovered from it.", { code: "bad_signature" });
    }
  }

  const ins = getInstructions(state).find((i) => i.invoiceKey === m.invoiceKey) as Instruction | undefined;
  const evRef = { txHash: m.txHash as Hex32, logIndex: m.logIndex };
  const result = await addSignedAllocation(state, signedAllocationFrom(state, m, signature, signer));
  if (!result.ok) {
    throw new CliError(`rejected: ${explainReject(result.code, result.detail, { state, invoice: ins, event: evRef, amount: m.amount, signer })} [${result.code}]`, { code: result.code });
  }
  const label = invoiceLabels(state).get(m.invoiceKey) ?? m.invoiceKey;
  if (result.duplicate) {
    if (ctx.json) ctx.emit({ ok: true, status: "duplicate_ignored", invoice: label, changed: false });
    else ctx.say(`Duplicate ignored: this exact allocation of ${formatQusdc(m.amount)} to ${label} is already recorded. Nothing changed.`);
    return 0;
  }
  writeWorkspace(ctx.ledgerFile, result.state);
  const iv = summarize(result.state).invoices.find((i) => i.invoiceKey === m.invoiceKey);
  if (ctx.json) {
    ctx.emit({ ok: true, status: "accepted", invoice: label, event: `${m.txHash}:${m.logIndex}`, amount: m.amount.toString(), signer, invoiceStatus: iv?.status, changed: true });
    return 0;
  }
  ctx.say(`Accepted: ${formatQusdc(m.amount)} QUSDC of ${shortTx(m.txHash, m.logIndex)} allocated to ${label}, signed by ${checksum(signer)} (SIGNER).`);
  ctx.say(`${label} is now ${iv?.status ?? "updated"} (${formatQusdc(iv?.allocated ?? "0")} of ${formatQusdc(iv?.amount ?? "0")} allocated).`);
  return 0;
}

async function remove(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, { invoice: { type: "string" }, "invoice-key": { type: "string" }, event: { type: "string" }, "msg-id": { type: "string" }, "pmt-inf-id": { type: "string" } }, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(ALLOCATE_USAGE);
    return 0;
  }
  if (values.event === undefined) throw new UsageError("--event is required");
  const state = openWorkspace(ctx, null);
  const ins = pickInvoice(state, values);
  const ev = resolveKnownEvent(state, values.event);
  const label = invoiceLabels(state).get(ins.invoiceKey) ?? clean(ins.endToEndId);
  const target = getSignedAllocations(state).find((a) => a.invoiceKey.toLowerCase() === ins.invoiceKey.toLowerCase() && a.txHash.toLowerCase() === ev.txHash.toLowerCase() && a.logIndex === ev.logIndex);
  if (!target) {
    throw new CliError(
      `there is no signed allocation of ${label} on ${shortTx(ev.txHash, ev.logIndex)}, so there is nothing to withdraw. Only signed allocations can be withdrawn: an allocation that comes from a reference in the payment's own calldata is derived from the chain.`,
      { code: "no_such_allocation" },
    );
  }
  const res = removeSignedAllocation(state, target.digest);
  if (!res.removed) throw new CliError("the engine did not remove that allocation; nothing was changed.", { code: "not_removed" });
  writeWorkspace(ctx.ledgerFile, res.state);
  const iv = summarize(res.state).invoices.find((i) => i.invoiceKey === ins.invoiceKey);
  if (ctx.json) {
    ctx.emit({ ok: true, status: "withdrawn", invoice: label, event: `${ev.txHash}:${ev.logIndex}`, amount: target.amount, signer: target.signer, digest: target.digest, invoiceStatus: iv?.status, changed: true });
    return 0;
  }
  ctx.say(`Withdrawn: the signed allocation of ${formatQusdc(target.amount)} QUSDC from ${shortTx(ev.txHash, ev.logIndex)} to ${label} (signed by ${checksum(target.signer)}).`);
  ctx.say(`${label} is now ${iv?.status ?? "updated"} (${formatQusdc(iv?.allocated ?? "0")} of ${formatQusdc(iv?.amount ?? "0")} allocated).`);
  ctx.say("A report that was already anchored is unaffected; the next report will not contain this signature.");
  return 0;
}
