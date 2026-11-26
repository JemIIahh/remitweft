// DEVELOPMENT ONLY. A build never contains this file: pages/Ledger.tsx imports it behind
// `import.meta.env.DEV`. It runs the REAL workspace controller against the functional layer's fake
// wallet and fake chain (workspace/fake-qie.ts, their test support), so that every state of the
// live ledger can be looked at and screenshotted without a wallet, a key or a network.
//
//   /app/ledger?preview=fake            a wallet that connects, a configured registry, an unbound payer
//     &anchor=none                      no registry is trusted (a manual address may be supplied)
//     &wallet=none                      no wallet in the browser
//     &net=wrong                        the wallet is on another network
//     &bound=here | elsewhere           the paying wallet is already bound to this ledger / to another
//     &decline=connect | send | sign    the next wallet prompt of that kind is declined
//     &slow=700                         milliseconds between polls, so that the phases can be seen
//     &trust=pinned                     the registry is pinned in the build, not merely configured
//     &draft=broken                     a saved draft that cannot be opened is waiting in this browser
//     &malformed=1                      once a ledger has invoices, one of them reaches the page with an
//                                       amount that is not a number, as a damaged stored record would: the
//                                       page cannot be drawn, and the boundary around it says so
//     &stale=1                          the first bind, payment or anchor confirmed on a sheet is refused with
//                                       `quote_stale`. SYNTHETIC, and to be removed: it stands in for the
//                                       workspace's own refusal until that is on main.
//     &displaced=cap                    once one allocation is signed, draws a second signature on the same
//                                       transfer, to another invoice, that runs over the transfer's cap.
//                                       SYNTHETIC, and the only synthetic state here: the workspace refuses to
//                                       make a signature that does not fit, so no path through the page leads
//                                       to one. The real one keeps counting; the drawn one counts for nothing,
//                                       closes the report gates, and can be "withdrawn" (from the drawing).
//
// The banner's two buttons switch the fake wallet to its second account (PREVIEW_SECOND_WALLET) and
// back, or to another network and back, and tell the page as a real wallet does (accountsChanged,
// chainChanged). That is how a confirm sheet is seen re-quoting under an open wallet change. List
// the second account among the paying wallets when creating the ledger to see it bind or pay.
//
// A signature displaced by a chain reference is reached for real, with no parameter:
//   1. import an invoice for 25.00 owed to PREVIEW_SUPPLIER (the sample form will do);
//   2. add PREVIEW_REFERENCED_TX by hash: 25.00 to that supplier, carrying a reference to an invoice
//      this ledger has not imported, so here it is a plain transfer;
//   3. sign it to the invoice from step 1;
//   4. import a pain.001 whose invoice has the UETR PREVIEW_REFERENCED_UETR (25.00, same supplier).
// The payment's own reference now names that invoice, and the signature from step 3 no longer counts.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Address, AllocationView, Hex16, Hex32 } from "@remitweft/core";
import { displacedPlain } from "../../engine/messages";
import { formatQusdc, shortHex } from "../../lib/format";
import type { DisplacedAllocation, Gate, Outcome, Workspace } from "../../workspace/api";
import { accounts } from "@remitweft/core/testkit";
import { createWorkspace, type WorkspaceController } from "../../workspace/controller";
import { FakeQie } from "../../workspace/fake-qie";
import type { Eip1193Provider } from "../../wallet/signer";
import { LedgerBoundary } from "./LedgerBoundary";
import { LiveLedger } from "./LiveLedger";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const OTHER_LEDGER = ("0x" + "5c".repeat(32)) as Hex32;
/** the supplier the preview's sample invoices are owed to */
export const PREVIEW_SUPPLIER = "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71" as Address;
/** a plain 25.00 transfer to that supplier that "someone else sent", for adding by hash */
export const PREVIEW_PLAIN_TX = ("0x" + "a1".repeat(32)) as Hex32;
/** a 25.00 payment to that supplier whose calldata carries a reference to an invoice the ledger does not hold yet */
export const PREVIEW_REFERENCED_TX = ("0x" + "b2".repeat(32)) as Hex32;
/** the UETR that payment carries: a pain.001 row with this UETR is the invoice it names */
export const PREVIEW_REFERENCED_UETR = "7c1d9e52-3a4b-4f60-9d21-5e8a0b6c4f13";

/** the account the fake wallet switches to: the testkit's public "payer" key, which has no funds anywhere */
export const PREVIEW_SECOND_WALLET = accounts.payer.address.toLowerCase() as Address;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What the banner can do to the fake wallet while the page is open. */
interface WalletControls {
  switchAccount(): void;
  switchNetwork(): void;
}

function build(params: URLSearchParams): { controller: WorkspaceController; controls: WalletControls } {
  const qie = new FakeQie();
  const slow = Number(params.get("slow") ?? 650);
  const trusted = params.get("anchor") !== "none";
  // The contract is on the fake chain whatever this "build" trusts: with &anchor=none its address can be typed in.
  qie.deployAnchor(VERIFIER);
  if (params.get("net") === "wrong") qie.chainIdHex = "0x1";
  if (params.get("bound") === "elsewhere") qie.bind(VERIFIER, qie.address, OTHER_LEDGER);
  const decline = params.get("decline");
  if (decline === "connect" || decline === "send" || decline === "sign") qie.decline = decline;
  qie.addTransfer({ txHash: PREVIEW_PLAIN_TX, from: qie.address, to: PREVIEW_SUPPLIER, value: 25_000_000n });
  qie.addTransfer({ txHash: PREVIEW_REFERENCED_TX, from: qie.address, to: PREVIEW_SUPPLIER, value: 25_000_000n, uetr: `0x${PREVIEW_REFERENCED_UETR.replace(/-/g, "")}` as Hex16 });

  // The wallet can be switched to a second account, or to another network, under the open page.
  let second = false;
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const emit = (event: string, payload: unknown) => listeners.get(event)?.forEach((fn) => fn(payload));
  const controls: WalletControls = {
    switchAccount() {
      second = !second;
      emit("accountsChanged", [second ? PREVIEW_SECOND_WALLET : qie.address]);
    },
    switchNetwork() {
      qie.chainIdHex = qie.chainIdHex === "0x7c6" ? "0x1" : "0x7c6";
      emit("chainChanged", qie.chainIdHex);
    },
  };

  // A transaction takes a couple of polls to be mined, so that "sent" and "confirmations" are seen.
  const provider: Eip1193Provider = {
    request: async (args) => {
      if (args.method === "eth_sendTransaction" || args.method === "eth_requestAccounts" || args.method === "eth_signTypedData_v4") await sleep(slow);
      if (args.method === "eth_sendTransaction") qie.hideForPolls = 2;
      const answer = await qie.provider.request(args);
      const accountsAsked = args.method === "eth_accounts" || args.method === "eth_requestAccounts";
      return second && accountsAsked && Array.isArray(answer) && answer.length > 0 ? [PREVIEW_SECOND_WALLET] : answer;
    },
    on: (event: string, fn: (payload: unknown) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)?.add(fn);
    },
    removeListener: (event: string, fn: (payload: unknown) => void) => {
      listeners.get(event)?.delete(fn);
    },
  };

  const controller = createWorkspace({
    provider: () => (params.get("wallet") === "none" ? null : provider),
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }) },
    // "&draft=broken": something was saved here and it cannot be read. Removing it empties the slot.
    storage: params.get("draft") === "broken" ? brokenDraft() : null,
    trustedAnchor: trusted ? { address: VERIFIER, trust: params.get("trust") === "pinned" ? "pinned" : "configured" } : { address: null, trust: "none" },
    sleep,
    wait: { intervalMs: slow, sleep, timeoutMs: 60_000 },
    providerName: () => "Preview wallet",
    download: () => undefined,
  });

  if (params.get("bound") === "here") {
    // The wallet "already bound itself": as soon as the ledger has an id, the fake chain says so.
    const stop = controller.subscribe(() => {
      const ledger = controller.getSnapshot().state.ledger;
      if (!ledger?.verifier) return;
      stop();
      qie.bind(ledger.verifier, qie.address, ledger.ledgerId);
    });
  }
  return { controller, controls };
}

/** A browser store that holds one damaged draft, whatever key is asked for, until it is removed. */
function brokenDraft() {
  let saved: string | null = '{"v":1,"report":{"schema":"remitweft.report/v1","inv';
  return {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
    removeItem: () => {
      saved = null;
    },
  };
}

/** the digest of the drawn over-cap signature: it is on no ledger */
const OVER_CAP_DIGEST = ("0x" + "5e".repeat(32)) as Hex32;

/**
 * Draws a second signature on the transfer that already carries one, to another invoice: together
 * they would assign more than the transfer holds, so the later one counts for nothing (over_cap).
 * Only what the page is shown changes. The workspace itself holds no such signature.
 */
function withOverCap(workspace: Workspace, onWithdraw: () => void): Workspace {
  const view = workspace.state.view;
  const signed = view?.invoices.flatMap((i) => i.allocations).find((a) => a.label === "SIGNER" && a.digest && !a.conflict);
  const event = view?.events.find((e) => e.eventKey === signed?.eventKey);
  const other = view?.invoices.find((i) => i.invoiceKey !== signed?.invoiceKey && BigInt(i.remaining) > 0n);
  if (!view || !signed || !event || !other) return workspace;
  const amount = BigInt(event.value) < BigInt(other.remaining) ? event.value : other.remaining;
  const drawn: AllocationView = { kind: "treasury-decision", label: "SIGNER", invoiceKey: other.invoiceKey, eventKey: event.eventKey, amount, ...(signed.signer ? { signer: signed.signer } : {}), digest: OVER_CAP_DIGEST, conflict: "over_cap" };
  // the functional layer's own sentence, so the preview reads as the real state would
  const plain = displacedPlain("over_cap", { amount: formatQusdc(amount), transfer: shortHex(event.txHash, 6, 4), invoice: other.endToEndId });
  const displaced: DisplacedAllocation = { digest: OVER_CAP_DIGEST, invoiceKey: other.invoiceKey, eventKey: event.eventKey, amount, reason: "over_cap", plain };
  const gate: Gate = { ok: false, code: "allocation_displaced", plain: `A signed allocation no longer counts, so a report can't be built until it is withdrawn. ${plain}` };
  return {
    actions: {
      ...workspace.actions,
      withdrawAllocation: (digest) => {
        if (digest !== OVER_CAP_DIGEST) return workspace.actions.withdrawAllocation(digest);
        onWithdraw();
        return { ok: true, view };
      },
    },
    state: {
      ...workspace.state,
      displaced: [...workspace.state.displaced, displaced],
      gates: { ...workspace.state.gates, buildReport: gate, ...(workspace.state.gates.anchor.ok ? { anchor: gate } : {}) },
      view: { ...view, invoices: view.invoices.map((i) => (i.invoiceKey === other.invoiceKey ? { ...i, allocations: [...i.allocations, drawn] } : i)) },
    },
  };
}

export default function PreviewLedger({ query }: { query: string }) {
  const { controller, controls } = useMemo(() => build(new URLSearchParams(query)), [query]);
  const workspace = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => controller.init(), [controller]);
  const [capWithdrawn, setCapWithdrawn] = useState(false);
  const staleLeft = useRef(new URLSearchParams(query).get("stale") === "1" ? 1 : 0);
  const shown = useMemo(() => {
    const drawn = new URLSearchParams(query).get("displaced") === "cap" && !capWithdrawn ? withOverCap(workspace, () => setCapWithdrawn(true)) : workspace;
    if (staleLeft.current === 0) return drawn;
    // "&stale=1": the first confirmed transaction is refused as the workspace will refuse a stale quote
    const once = <A extends unknown[], R extends object>(real: (...a: A) => Promise<Outcome<R>>) => (...a: A): Promise<Outcome<R>> => {
      if (staleLeft.current === 0) return real(...a);
      staleLeft.current -= 1;
      return Promise.resolve({ ok: false, code: "quote_stale", plain: "Your wallet's account or network changed after this was shown, so what you confirmed is no longer what would be signed.", retryable: true });
    };
    const a = drawn.actions;
    return { state: drawn.state, actions: { ...a, bindPayer: once(a.bindPayer), payWithReference: once(a.payWithReference), payPlain: once(a.payPlain), anchor: once(a.anchor) } };
  }, [query, workspace, capWithdrawn]);
  // "&malformed=1": a record in a shape the page cannot draw, until the ledger is reset
  const [malformed, setMalformed] = useState(() => new URLSearchParams(query).get("malformed") === "1");
  const view = shown.state.view;
  const drawn: Workspace =
    malformed && view && view.invoices.length > 0 ? { actions: shown.actions, state: { ...shown.state, view: { ...view, invoices: view.invoices.map((inv, i) => (i === 0 ? { ...inv, remaining: "12.5 QUSDC" } : inv)) } } } : shown;
  return (
    <LedgerBoundary
      onReset={() => {
        setMalformed(false);
        controller.getSnapshot().actions.reset();
      }}
    >
    <LiveLedger
      workspace={drawn}
      banner={
        <p role="note" data-testid="preview-banner" className="flex flex-wrap items-start gap-3 rounded-xl border border-hint/45 bg-hint/[0.07] px-4 py-3 text-[13.5px] leading-relaxed text-bone">
          <span className="mt-[1px] inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] whitespace-nowrap text-hint uppercase">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
            Dev preview
          </span>
          <span className="min-w-0 flex-1">A fake wallet and a fake chain, for looking at this page's states. Nothing here is on QIE, and this mode does not exist in a build.</span>
          <span className="flex shrink-0 flex-wrap gap-2 max-sm:w-full">
            <button type="button" data-testid="preview-switch-account" onClick={controls.switchAccount} className="rounded-full border border-hint/45 px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] text-hint uppercase hover:border-hint">
              Switch account
            </button>
            <button type="button" data-testid="preview-switch-network" onClick={controls.switchNetwork} className="rounded-full border border-hint/45 px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] text-hint uppercase hover:border-hint">
              Switch network
            </button>
          </span>
        </p>
      }
    />
    </LedgerBoundary>
  );
}
