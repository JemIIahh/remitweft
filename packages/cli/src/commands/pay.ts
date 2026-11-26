import { QUSDC, buildTransferCalldata, hex16ToUuid, summarize, type Address } from "@remitweft/core";
import { CAST_OPTIONS, listOption, parse } from "../args.js";
import { castSendRaw, printedRpc, signerFlags } from "../castcmd.js";
import { CliError, type Ctx } from "../context.js";
import { AmountError, formatQusdc, parseQusdc } from "../amount.js";
import { byteLength, checksum } from "../format.js";
import { pickInvoice, invoiceLabels } from "../resolve.js";
import { clean } from "../shell.js";
import { hint, loadSound } from "../guard.js";

export const PAY_USAGE = `remitweft pay <endToEndId> | --invoice-key <0x…32 bytes> [--amount <QUSDC>] [--plain] [--msg-id <id>] [--pmt-inf-id <id>]
                 [--payer <addr>] [--rpc <url>] [--account <keystore> | --cast-signer "<cast flags>"] [--legacy]

Prints the exact calldata for paying one invoice, and the \`cast send\` command that sends it. It NEVER sends.
By default the calldata carries the invoice's UETR as a reference (88 bytes: transfer + "RWFT" + UETR), so the
payment is tied to the invoice on chain. --plain sends a bare 68-byte transfer instead (no reference).
--amount defaults to what the ledger still has open on the invoice.
The printed \`cast send\` carries \`--from <payer>\`: cast refuses to send if the keystore behind --account (or the
other signer flags) is not that wallet. A ledger with several payers needs --payer to say which one pays.
It prints nothing at all from a workspace that fails the engine's consistency rules (an edited or damaged file).`;

/** The wallet that must send the payment: the ledger's only payer, or the one named with --payer (it must be a payer of this ledger). */
export function pickPayer(payers: Address[], flag: string | undefined): Address {
  if (flag !== undefined) {
    const hit = payers.find((p) => p.toLowerCase() === flag.toLowerCase());
    if (!hit) throw new CliError(`${clean(flag)} is not a payer of this ledger. Its payers: ${payers.map(checksum).join(", ")}.`, { code: "unknown_payer" });
    return hit;
  }
  if (payers.length === 1) return payers[0] as Address;
  throw new CliError(`this ledger has ${payers.length} payers (${payers.map(checksum).join(", ")}); say which one pays with --payer <address>.`, { code: "payer_required" });
}

export async function pay(args: string[], ctx: Ctx): Promise<number> {
  const { values, positionals } = parse(
    args,
    { ...CAST_OPTIONS, amount: { type: "string" }, payer: { type: "string" }, plain: { type: "boolean" }, "invoice-key": { type: "string" }, "msg-id": { type: "string" }, "pmt-inf-id": { type: "string" } },
    { min: 0, max: 1, names: "<endToEndId>" },
  );
  if (values.help) {
    ctx.say(PAY_USAGE);
    return 0;
  }
  const { state, cfg } = await loadSound(ctx, "pay", listOption(values.rpc));
  const sender = pickPayer(cfg.ledger.payers, values.payer);
  const ins = pickInvoice(state, values, positionals[0]);
  const view = summarize(state).invoices.find((i) => i.invoiceKey === ins.invoiceKey);
  const labels = invoiceLabels(state);
  const label = labels.get(ins.invoiceKey) ?? clean(ins.endToEndId);
  const warnings: string[] = [];

  let amount: bigint;
  try {
    if (values.amount !== undefined) {
      amount = parseQusdc(values.amount, { what: "--amount" });
    } else {
      const remaining = BigInt(view?.remaining ?? ins.amount);
      if (remaining === 0n) {
        throw new CliError(`${label} is already fully allocated (${formatQusdc(ins.amount)} of ${formatQusdc(ins.amount)}). Pass --amount to pay it again anyway.`, { code: "already_settled" });
      }
      amount = remaining;
    }
  } catch (e) {
    if (e instanceof AmountError) throw new CliError(e.message, { code: "bad_amount" });
    throw e;
  }

  const plain = values.plain === true;
  const calldata = buildTransferCalldata(ins.creditorWallet, amount, plain ? undefined : ins.uetr);
  const bytes = byteLength(calldata);
  const remainingUnits = BigInt(view?.remaining ?? ins.amount);
  if (amount > remainingUnits) warnings.push(`${formatQusdc(amount)} is more than the ${formatQusdc(remainingUnits)} still open on ${label}; the excess would show as unallocated surplus.`);
  if (plain) {
    const rivals = summarize(state).invoices.filter((i) => i.invoiceKey !== ins.invoiceKey && i.creditorWallet === ins.creditorWallet && BigInt(i.remaining) > 0n);
    warnings.push(
      rivals.length > 0
        ? `A plain transfer carries no reference, and ${rivals.length === 1 ? "another invoice is" : `${rivals.length} other invoices are`} open to the same supplier (${rivals.map((r) => labels.get(r.invoiceKey) ?? clean(r.endToEndId)).join(", ")}): it will stay unresolved until a signer allocates it.`
        : "A plain transfer carries no reference: it settles nothing by itself until a signer allocates it to an invoice.",
    );
  }

  const cast = castSendRaw(QUSDC, calldata, { rpcUrl: printedRpc(values.rpc), from: sender, signer: signerFlags({ castSigner: values["cast-signer"], account: values.account }), legacy: values.legacy === true });
  if (ctx.json) {
    ctx.emit({
      ok: true,
      invoice: { endToEndId: ins.endToEndId, invoiceKey: ins.invoiceKey, creditorName: ins.creditorName },
      token: QUSDC,
      to: ins.creditorWallet,
      amount: amount.toString(),
      amountQusdc: formatQusdc(amount),
      reference: plain ? null : { tag: "RWFT", uetr: ins.uetr, uetrOrigin: ins.uetrOrigin },
      calldata,
      calldataBytes: bytes,
      payers: cfg.ledger.payers,
      from: sender,
      castCommand: cast,
      warnings,
    });
    return 0;
  }
  ctx.say(`Pay ${label}: ${formatQusdc(amount)} QUSDC to ${clean(ins.creditorName)}`);
  ctx.say(`  token      QUSDC ${checksum(QUSDC)} (chain 1990)`);
  ctx.say(`  to         ${checksum(ins.creditorWallet)}`);
  ctx.say(`  invoice    ${formatQusdc(ins.amount)} QUSDC${view ? `, ${formatQusdc(view.allocated)} allocated so far` : ""}`);
  ctx.say(
    plain
      ? "  reference  none (--plain): a bare transfer"
      : `  reference  RWFT + UETR ${hex16ToUuid(ins.uetr)} (${ins.uetrOrigin === "file" ? "from the file" : "derived"}): ties this payment to ${label} on chain`,
  );
  ctx.say(`  calldata   ${calldata}   (${bytes} bytes)`);
  for (const w of warnings) ctx.say(`  note: ${w}`);
  ctx.say(`Send it yourself FROM ${checksum(sender)}${cfg.ledger.payers.length > 1 ? " (one of this ledger's payers)" : " (this ledger's payer)"}. The command carries --from ${checksum(sender)}, so cast refuses to send from any other wallet. RemitWeft never sends anything. This spends QUSDC and gas:`);
  ctx.say(`  ${cast}`);
  ctx.say(`When it has 2 confirmations, record it: ${hint(ctx, "remitweft event add <txHash>")}`);
  return 0;
}
