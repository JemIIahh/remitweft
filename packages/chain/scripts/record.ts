/**
 * Record real QIE mainnet transactions into a ChainFixture JSON file. Read-only RPC; no key, no gas.
 *
 *   pnpm --filter @remitweft/chain record -- [--out fixtures/mainnet/recorded.json] [--provenance "..."] [--delay-ms 600] <txHash[=label]>...
 *
 * `--out` is relative to the repository root. Every QUSDC Transfer log in each tx is decoded with the same
 * rules as the live reader and stored under `decoded`, so tests can later compare a live read to the recording.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CHAIN_ID, MIN_CONFIRMATIONS, QUSDC, RPC_URLS, TRANSFER_TOPIC0, type Hex32 } from "@remitweft/core";
import {
  FIXTURE_SCHEMA, createChainReader, evaluateTransfer, receiptToRpc, txToRpc,
  type ChainFixture, type FixtureTx,
} from "../src/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function parseArgs(argv: string[]) {
  const o = { out: "fixtures/mainnet/recorded.json", provenance: "recorded from QIE mainnet by @remitweft/chain", delayMs: 600, txs: [] as { hash: string; label?: string }[] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") continue;
    if (a === "--out") o.out = argv[++i] ?? o.out;
    else if (a === "--provenance") o.provenance = argv[++i] ?? o.provenance;
    else if (a === "--delay-ms") o.delayMs = Number(argv[++i]);
    else if (a.startsWith("0x")) {
      const [hash, ...label] = a.split("=");
      o.txs.push({ hash: hash!, ...(label.length ? { label: label.join("=") } : {}) });
    } else throw new Error(`unknown argument ${a}`);
  }
  if (o.txs.length === 0) throw new Error("usage: record [--out file] [--provenance text] [--delay-ms n] <txHash[=label]>...");
  if (!Number.isFinite(o.delayMs) || o.delayMs < 0) throw new Error("--delay-ms must be a non-negative number");
  return o;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const reader = createChainReader({ minIntervalMs: args.delayMs });
  await reader.chainId(); // throws wrong_chain / rpc_unavailable

  const transactions: FixtureTx[] = [];
  let headBlock = 0;
  for (const { hash, label } of args.txs) {
    const raw = await reader.fetchRaw(hash as Hex32);
    if (!raw.ok) throw new Error(`${hash}: ${raw.code}: ${raw.detail}`);
    headBlock = Math.max(headBlock, raw.head);
    const decoded: NonNullable<FixtureTx["decoded"]> = [];
    for (const log of raw.receipt.logs) {
      if (log.address !== QUSDC || log.topics[0] !== TRANSFER_TOPIC0) continue;
      const r = evaluateTransfer({ txHash: raw.receipt.txHash, logIndex: log.logIndex, receipt: raw.receipt, tx: raw.tx, head: raw.head, minConfirmations: MIN_CONFIRMATIONS, sources: raw.sources });
      if (r.ok) decoded.push({ logIndex: log.logIndex, callKind: r.callKind, event: r.event });
      else console.warn(`  ${hash} log ${log.logIndex}: not recorded as decoded (${r.code}: ${r.detail})`);
    }
    transactions.push({
      txHash: raw.receipt.txHash,
      ...(label ? { label } : {}),
      provenance: args.provenance,
      receipt: receiptToRpc(raw.receipt),
      tx: txToRpc(raw.tx),
      decoded,
    });
    console.log(`recorded ${hash} block ${raw.receipt.blockNumber}, ${raw.receipt.logs.length} log(s), ${decoded.length} decoded, sources ${raw.sources}`);
  }

  const fixture: ChainFixture = {
    schema: FIXTURE_SCHEMA,
    chainId: CHAIN_ID,
    provenance: args.provenance,
    recordedAt: new Date().toISOString(),
    sources: [...RPC_URLS],
    headBlock,
    transactions,
  };
  const out = resolve(repoRoot, args.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(fixture, null, 2) + "\n");
  const s = reader.stats();
  console.log(`wrote ${out} (head ${headBlock}); requests ${s.requests}, retries ${s.retries}, failures ${s.failures}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
