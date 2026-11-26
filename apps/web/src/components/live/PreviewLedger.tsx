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
//     &displaced=1                      draws the first signed allocation as displaced by a chain reference.
//                                       SYNTHETIC: the engine does not produce that state yet, so the preview
//                                       marks one to show how the page draws it. Withdrawing it is real.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Address, Hex32 } from "@remitweft/core";
import { formatQusdc } from "../../lib/format";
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
    storage: null,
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

/** Marks the first signed allocation as displaced, in what the page is shown. Nothing in the workspace changes. */
function withDisplaced(workspace: Workspace): Workspace {
  const view = workspace.state.view;
  const signed = view?.invoices.flatMap((i) => i.allocations).find((a) => a.label === "SIGNER" && a.digest);
  if (!view || !signed?.digest) return workspace;
  const invoice = view.invoices.find((i) => i.invoiceKey === signed.invoiceKey);
  const displaced: DisplacedAllocation = {
    digest: signed.digest,
    invoiceKey: signed.invoiceKey,
    eventKey: signed.eventKey,
    amount: signed.amount,
    plain: `The signed allocation of ${formatQusdc(signed.amount)} QUSDC to ${invoice?.endToEndId ?? "an invoice"} no longer counts: a payment that carries a reference in its own calldata names its invoice, and the chain's word wins. Withdraw the signature.`,
  };
  return {
    actions: workspace.actions,
    state: {
      ...workspace.state,
      displaced: [displaced],
      view: { ...view, invoices: view.invoices.map((i) => ({ ...i, allocations: i.allocations.map((a) => (a.digest === signed.digest ? { ...a, conflict: "reference_displaced" as const } : a)) })) },
    },
  };
}

export default function PreviewLedger({ query }: { query: string }) {
  const controller = useMemo(() => build(new URLSearchParams(query)), [query]);
  const workspace = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => controller.init(), [controller]);
  const shown = useMemo(() => (new URLSearchParams(query).get("displaced") === "1" ? withDisplaced(workspace) : workspace), [query, workspace]);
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
