import type { EvidenceLabel } from "@remitweft/core";
import { CHAIN_ID, EXPLORER_URL, MIN_CONFIRMATIONS, PAIN001_VERSION, QUSDC, REF_TAG, RPC_URLS } from "@remitweft/core";
import { useShellMode } from "../components/shell/ShellContext";
import { TrustChip } from "../components/TrustChip";
import { CARD, DotChip, EvidenceChip, Hash, MICRO, Notice, PageHead, SectionRule } from "../components/ui";
import { ANCHOR_NOT_DEPLOYED, trustedAnchor } from "../lib/anchor";
import { NO_GATEWAY } from "../lib/copy";
import { checksum } from "../lib/format";

type State = "measured" | "gated" | "configured" | "rehearsed";

const STATE_WORD: Record<State, string> = { measured: "Measured", configured: "Configured", gated: "Owner-gated", rehearsed: "Local rehearsal" };
/** The chain's colour for what was read from mainnet, amber for what is local, a quiet dot for what waits. */
const STATE_DOT: Record<State, string> = { measured: "bg-chain", configured: "bg-current", gated: "bg-current opacity-35", rehearsed: "bg-hint" };

interface Item {
  title: string;
  state: State;
  text: string;
}

/** What has been measured against QIE mainnet, what was rehearsed locally, and what still waits on the owner. It mirrors docs/EVIDENCE.md §0 (2026-11-26). */
const ITEMS = (anchor: string | null): Item[] => [
  {
    title: "Can a gateway instruction be traced to a mainnet transfer?",
    state: "measured",
    text: "A link exists inside the QIE ISO 20022 gateway, behind an API key. A third party cannot read it, so RemitWeft does not rely on it.",
  },
  {
    title: "Is there a place on chain to carry an instruction's reference?",
    state: "measured",
    text: "Yes. QUSDC's transfer accepts bytes after its arguments: 16 and 32 byte suffixes both returned true in an eth_call on mainnet.",
  },
  {
    title: "Do real mainnet QUSDC transfers decode correctly?",
    state: "measured",
    text: "On four real third-party transfers. Decoding only: they are not RemitWeft payments and are never presented as such.",
  },
  {
    title: "A real RemitWeft payment, end to end, on mainnet",
    state: "gated",
    text: "Needs the treasury wallet funded with a little QIE and QUSDC. Until then every ledger in this app is a labelled local fixture.",
  },
  {
    title: "ReportAnchor on QIE mainnet",
    state: anchor ? "configured" : "gated",
    text: anchor ? "This build trusts an address for it. That is configuration, not a measurement: every verification asks the chain whether a contract answers there." : `${ANCHOR_NOT_DEPLOYED[0]?.toUpperCase()}${ANCHOR_NOT_DEPLOYED.slice(1)}. A read-only deploy simulation against QIE returns the compiled contract's bytecode; deploying it needs the treasury signer.`,
  },
  {
    title: "The same flow, end to end, on a local chain",
    state: "rehearsed",
    text: "With zero funds: the real command line and the real verifier say VALID, then INVALID on a tampered copy, and this app's real actions run in a headless browser. Both are local rehearsals, and nothing in them is on QIE mainnet.",
  },
];

const PROVENANCE: ReadonlyArray<{ field: string; from: string; kind: EvidenceLabel }> = [
  { field: "Chain id, token contract, tx hash, log index, block, from, to, value", from: "The Transfer log in the transaction's receipt", kind: "CHAIN" },
  { field: "UETR in the calldata suffix", from: "The transaction's input, read by hash", kind: "CHAIN" },
  { field: "Which invoice an unreferenced transfer settles", from: "An EIP-712 allocation signed by an authorized signer", kind: "SIGNER" },
  { field: "Invoice id, supplier, amount due, wallets, UETR in the file", from: "The pain.001.001.09 instruction", kind: "IMPORTED" },
];

/** A value that is copied character by character: mono, in a small dark pill. */
const CODE = "rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12.5px] text-bone";
/** A section of the page: its head, then what it holds, with the same space above every one. */
const SECTION = "grid grid-cols-1 gap-6 pt-8";

/** Evidence: what is real, what is a sample, and where each field of a reconciled line comes from. */
export default function Evidence() {
  useShellMode("none");
  const { address: anchor, trust } = trustedAnchor();
  const pinned: Array<[string, React.ReactNode]> = [
    ["Chain id", <span key="c" className="num">{CHAIN_ID}</span>],
    ["QUSDC contract", <Hash key="q" value={checksum(QUSDC)} label="the QUSDC contract" head={10} tail={8} />],
    ["Decimals", <span key="d" className="num">6</span>],
    [
      "Reference tag",
      <span key="t" translate="no" className="flex items-center gap-2">
        RWFT <code className={CODE}>{REF_TAG}</code>
      </span>,
    ],
    ["Confirmations", <span key="m">{MIN_CONFIRMATIONS} minimum</span>],
    ["Instructions", <code key="p" translate="no" className={CODE}>{PAIN001_VERSION}</code>],
    [
      "RPC endpoints",
      <span key="r" translate="no" className="flex flex-wrap justify-end gap-2">
        {RPC_URLS.map((u) => (
          <code key={u} className={`${CODE} break-all`}>
            {u.replace("https://", "")}
          </code>
        ))}
      </span>,
    ],
    ["Explorer", <code key="e" translate="no" className={`${CODE} break-all`}>{EXPLORER_URL.replace("https://", "")}</code>],
    [
      "Trusted registry",
      <span key="a" className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {anchor ? <Hash value={checksum(anchor)} label="the trusted ReportAnchor" head={10} tail={8} /> : <span className="text-muted">{ANCHOR_NOT_DEPLOYED}</span>}
        <TrustChip trust={trust} />
      </span>,
    ],
  ];
  return (
    <div className="grid grid-cols-1 gap-8" data-testid="evidence-page">
      <PageHead title="What is real." muted="What is a sample.">
        Every claim on this page can be reproduced with a read-only call to QIE mainnet. What has not been done yet says so.
      </PageHead>

      <Notice icon="alert" tone="hint">
        {NO_GATEWAY} Imported instructions are labelled sample or uploaded. A gateway source is refused unless a real gateway record id comes with it, and there is none.
      </Notice>

      <section aria-labelledby="ev-status" className={SECTION}>
        <SectionRule id="ev-status" title="Measured, and still to do" aside="As of 26 Nov 2026" />
        <ul className={`${CARD} overflow-hidden`}>
          {ITEMS(anchor).map((item) => (
            <li key={item.title} className="grid grid-cols-1 gap-x-8 gap-y-3 border-t border-rule p-6 first:border-t-0 sm:px-8 md:grid-cols-[10rem_minmax(0,1fr)]">
              <div>
                <DotChip dot={STATE_DOT[item.state]} className={item.state === "gated" ? "text-muted" : item.state === "rehearsed" ? "text-hint" : "text-bone"}>
                  {STATE_WORD[item.state]}
                </DotChip>
              </div>
              <div className="grid grid-cols-1 gap-2">
                <h3 className="text-base leading-snug font-bold tracking-tight text-bone">{item.title}</h3>
                <p className="max-w-3xl text-[15px] leading-relaxed text-muted">{item.text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="ev-prov" className={SECTION}>
        <SectionRule id="ev-prov" title="Where each field comes from" />
        <div className={`${CARD} overflow-hidden`} role="table" aria-label="Field provenance">
          <div role="row" className="hidden grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_8rem] gap-x-8 border-b border-rule px-8 py-4 md:grid">
            {["Field", "Comes from", "Label"].map((h) => (
              <span key={h} role="columnheader" className={MICRO}>
                {h}
              </span>
            ))}
          </div>
          {PROVENANCE.map((row) => (
            <div key={row.field} role="row" className="grid grid-cols-1 gap-x-8 gap-y-2 border-t border-rule p-6 first:border-t-0 sm:px-8 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_8rem] md:items-center md:first:border-t md:[&:nth-child(2)]:border-t-0">
              <span role="cell" className="text-[15px] leading-snug text-bone">
                {row.field}
              </span>
              <span role="cell" className="text-[15px] leading-snug text-muted">
                {row.from}
              </span>
              <span role="cell">
                <EvidenceChip kind={row.kind} />
              </span>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="ev-pinned" className={SECTION}>
        <SectionRule id="ev-pinned" title="Pinned constants" aside="The spec's, not readings" />
        <dl className={`${CARD} grid grid-cols-1 gap-x-12 px-6 py-2 sm:px-8 lg:grid-cols-2`}>
          {pinned.map(([k, v]) => (
            <div key={k} className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule py-3 first:border-t-0 lg:[&:nth-child(2)]:border-t-0">
              <dt className={MICRO}>{k}</dt>
              <dd className="flex min-w-0 justify-end text-right text-[15px] text-bone">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
