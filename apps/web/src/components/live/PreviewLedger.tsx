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
//     &draft=broken                     a saved draft that cannot be opened is waiting in this browser
//     &displaced=cap                    draws the first signed allocation as one that runs over a cap.
//                                       SYNTHETIC: the page never lets a signature over a cap be made, so the
//                                       preview marks one to show how it is drawn. (&displaced=reference marks
//                                       it as displaced by a reference instead.) Withdrawing it is real.
//
// A signature displaced by a chain reference is reached for real, with no parameter:
//   1. import an invoice for 25.00 owed to PREVIEW_SUPPLIER (the sample form will do);
//   2. add PREVIEW_REFERENCED_TX by hash: 25.00 to that supplier, carrying a reference to an invoice
//      this ledger has not imported, so here it is a plain transfer;
//   3. sign it to the invoice from step 1;
//   4. import a pain.001 whose invoice has the UETR PREVIEW_REFERENCED_UETR (25.00, same supplier).
// The payment's own reference now names that invoice, and the signature from step 3 no longer counts.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Address, Hex16, Hex32 } from "@remitweft/core";
import { displacedPlain } from "../../engine/messages";
import { formatQusdc, shortHex } from "../../lib/format";
import type { DisplacedAllocation, Workspace } from "../../workspace/api";
import { createWorkspace, type WorkspaceController } from "../../workspace/controller";
import { FakeQie } from "../../workspace/fake-qie";
import type { Eip1193Provider } from "../../wallet/signer";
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function build(params: URLSearchParams): WorkspaceController {
  const qie = new FakeQie();
  const slow = Number(params.get("slow") ?? 650);
  const trusted = params.get("anchor") !== "none";
  if (trusted) qie.deployAnchor(VERIFIER);
  if (params.get("net") === "wrong") qie.chainIdHex = "0x1";
  if (params.get("bound") === "elsewhere") qie.bind(VERIFIER, qie.address, OTHER_LEDGER);
  const decline = params.get("decline");
  if (decline === "connect" || decline === "send" || decline === "sign") qie.decline = decline;
  qie.addTransfer({ txHash: PREVIEW_PLAIN_TX, from: qie.address, to: PREVIEW_SUPPLIER, value: 25_000_000n });
  qie.addTransfer({ txHash: PREVIEW_REFERENCED_TX, from: qie.address, to: PREVIEW_SUPPLIER, value: 25_000_000n, uetr: `0x${PREVIEW_REFERENCED_UETR.replace(/-/g, "")}` as Hex16 });

  // A transaction takes a couple of polls to be mined, so that "sent" and "confirmations" are seen.
  const provider: Eip1193Provider = {
    request: async (args) => {
      if (args.method === "eth_sendTransaction" || args.method === "eth_requestAccounts" || args.method === "eth_signTypedData_v4") await sleep(slow);
      if (args.method === "eth_sendTransaction") qie.hideForPolls = 2;
      return qie.provider.request(args);
    },
  };

  const controller = createWorkspace({
    provider: () => (params.get("wallet") === "none" ? null : provider),
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }) },
    // "&draft=broken": something was saved here and it cannot be read. Removing it empties the slot.
    storage: params.get("draft") === "broken" ? brokenDraft() : null,
    trustedAnchor: trusted ? { address: VERIFIER, trust: "configured" } : { address: null, trust: "none" },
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
  return controller;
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

type SyntheticReason = "reference_displaced" | "over_cap";

/** Marks the first signed allocation as one that no longer counts, in what the page is shown. Nothing in the workspace changes. */
function withDisplaced(workspace: Workspace, reason: SyntheticReason): Workspace {
  const view = workspace.state.view;
  const signed = view?.invoices.flatMap((i) => i.allocations).find((a) => a.label === "SIGNER" && a.digest);
  if (!view || !signed?.digest) return workspace;
  const invoice = view.invoices.find((i) => i.invoiceKey === signed.invoiceKey);
  const event = view.events.find((e) => e.eventKey === signed.eventKey);
  const displaced: DisplacedAllocation = {
    digest: signed.digest,
    invoiceKey: signed.invoiceKey,
    eventKey: signed.eventKey,
    amount: signed.amount,
    reason,
    // the functional layer's own sentence, so the preview reads as the real state does
    plain: displacedPlain(reason, { amount: formatQusdc(signed.amount), transfer: event ? shortHex(event.txHash, 6, 4) : "a transfer", invoice: invoice?.endToEndId ?? "an invoice" }),
  };
  return {
    actions: workspace.actions,
    state: {
      ...workspace.state,
      displaced: [displaced],
      view: { ...view, invoices: view.invoices.map((i) => ({ ...i, allocations: i.allocations.map((a) => (a.digest === signed.digest ? { ...a, conflict: reason } : a)) })) },
    },
  };
}

const syntheticReason = (query: string): SyntheticReason | null => {
  const v = new URLSearchParams(query).get("displaced");
  return v === "cap" ? "over_cap" : v === "reference" || v === "1" ? "reference_displaced" : null;
};

export default function PreviewLedger({ query }: { query: string }) {
  const controller = useMemo(() => build(new URLSearchParams(query)), [query]);
  const workspace = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => controller.init(), [controller]);
  const shown = useMemo(() => {
    const reason = syntheticReason(query);
    return reason ? withDisplaced(workspace, reason) : workspace;
  }, [query, workspace]);
  return (
    <LiveLedger
      workspace={shown}
      banner={
        <p role="note" data-testid="preview-banner" className="flex items-start gap-3 rounded-xl border border-hint/45 bg-hint/[0.07] px-4 py-3 text-[13.5px] leading-relaxed text-bone">
          <span className="mt-[1px] inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] whitespace-nowrap text-hint uppercase">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
            Dev preview
          </span>
          <span>A fake wallet and a fake chain, for looking at this page's states. Nothing here is on QIE, and this mode does not exist in a build.</span>
        </p>
      }
    />
  );
}
