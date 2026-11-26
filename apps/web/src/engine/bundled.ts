/**
 * The bundled LOCAL fixtures (fixtures/local/<name>.report.json + <name>.chain.json at the repo root) for a "pick a fixture"
 * list. Nothing in them was read from QIE mainnet: synthetic chain data, public test keys, a made-up ReportAnchor.
 *
 * Loaded with `import.meta.glob`, so the build includes whatever is in the folder, and an empty folder gives an empty list.
 * A file whose name is not in `KNOWN` is left out, because its expected verdict would be a guess.
 */
export interface BundledFixture {
  id: string;
  title: string;
  /** what the verifier is expected to say: "valid" or "invalid" (never "undetermined") */
  expect: "valid" | "invalid";
  /** one sentence about what it shows */
  shows: string;
  report: unknown;
  chainFixture: unknown;
  /** the files as bundled (for the strict, duplicate-key-checking `verifyReportText`) */
  reportText: string;
  chainFixtureText: string;
}

export const KNOWN: Record<string, { title: string; expect: "valid" | "invalid"; shows: string }> = {
  "s1-ambiguous": { title: "Two invoices, one payment", expect: "valid", shows: "Two equal invoices and one plain transfer: neither invoice is marked paid, and the transfer is ambiguous." },
  "s3-signed": { title: "One signed allocation", expect: "valid", shows: "A treasury signer assigned the transfer to invoice A: A is settled (SIGNER), B is still outstanding." },
  "s4-partial-referenced": { title: "Two partial payments with a reference", expect: "valid", shows: "Two 25.00 transfers carry invoice A's reference in their calldata: A is settled with no signature (CHAIN)." },
  "contract-payer": { title: "A paying wallet that is a contract", expect: "valid", shows: "The report is valid, and a note says the paying wallet is a contract: its binding is only as strong as that contract's own call policy, because an open relay can be bound by anyone." },
  superseded: { title: "A newer report exists", expect: "valid", shows: "Position 1 is anchored and a newer position 2 exists: still checked as disclosed, and flagged as superseded." },
  "s2-double-allocation": { title: "One transfer counted twice", expect: "invalid", shows: "The same 50.00 transfer is signed to both invoices, so an accounting rule fails." },
  "s6-tampered-amount": { title: "Signed amount edited", expect: "invalid", shows: "A signed allocation was edited after signing (30.00 to 50.00)." },
  "s6-tampered-txhash": { title: "Allocation re-pointed", expect: "invalid", shows: "An allocation was re-pointed at a transaction that is not in the report." },
  "s6-tampered-signer": { title: "Signer swapped", expect: "invalid", shows: "An allocation claims a signer who is not authorised." },
  "s6-extra-allocation": { title: "Allocation added after anchoring", expect: "invalid", shows: "A correctly signed allocation was added after the report was anchored: only the anchor check fails." },
  "s6-invoice-amount": { title: "Invoice amount lowered", expect: "invalid", shows: "An invoice amount was lowered after anchoring (50.00 to 30.00) so that it looks paid." },
  "not-anchored": { title: "Never anchored", expect: "invalid", shows: "A consistent report whose hash was never anchored." },
  "event-not-on-chain": { title: "Transfer not on chain", expect: "invalid", shows: "The report cites a transfer the chain does not have." },
  "wrong-verifier": { title: "A registry nobody trusts", expect: "invalid", shows: "The report names a different ReportAnchor than the one this chain file trusts, so nothing is read from it: any contract can claim to hold an anchor." },
  "displaced-signature": { title: "A signature a payment overrides", expect: "invalid", shows: "A payment carries invoice INV-REF's own reference, and a genuine signature sends the same transfer to INV-SIGNED: references win, so the signature is displaced and the report is rejected until it is withdrawn." },
  "duplicate-uetr": { title: "Two invoices, one payment reference", expect: "invalid", shows: "Two different invoices carry the same reference (UETR), so a payment's reference could not say which one it pays: an accounting rule fails." },
  "payer-not-bound": { title: "A wallet that belongs to another ledger", expect: "invalid", shows: "The paying wallet is bound to a different ledger on chain, so its transfers can't count here: a wallet belongs to exactly one ledger." },
};

const reports = import.meta.glob("../../../../fixtures/local/*.report.json", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;
const chains = import.meta.glob("../../../../fixtures/local/*.chain.json", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;

const nameOf = (path: string, suffix: string) => path.slice(path.lastIndexOf("/") + 1, -suffix.length);

export async function loadBundledFixtures(): Promise<BundledFixture[]> {
  const chainByName = new Map(Object.entries(chains).map(([p, load]) => [nameOf(p, ".chain.json"), load]));
  const out: BundledFixture[] = [];
  for (const [path, loadReport] of Object.entries(reports)) {
    const id = nameOf(path, ".report.json");
    const meta = KNOWN[id];
    const loadChain = chainByName.get(id);
    if (!meta || !loadChain) continue;
    const [reportText, chainFixtureText] = await Promise.all([loadReport(), loadChain()]);
    try {
      out.push({ id, ...meta, report: JSON.parse(reportText), chainFixture: JSON.parse(chainFixtureText), reportText, chainFixtureText });
    } catch {
      /* a bundled file that is not JSON is skipped rather than breaking the list */
    }
  }
  const order = Object.keys(KNOWN);
  return out.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}
