/**
 * A throwaway, UNSTYLED page to exercise the workspace by hand: plain HTML, no CSS, not mounted anywhere. Mount it temporarily
 * (for example `createRoot(el).render(<WorkspaceDebug />)`) to click through connect, create, import, pay, bind, build, anchor
 * and verify against a real wallet. The design lane builds the real pages against `useWorkspace()`.
 */
import { useState } from "react";
import { useWorkspace } from "./useWorkspace";
import type { Outcome } from "./api";

export function WorkspaceDebug() {
  const { state, actions } = useWorkspace();
  const [last, setLast] = useState<string>("");
  const [tx, setTx] = useState("");
  const [invoice, setInvoice] = useState("");
  const [anchor, setAnchor] = useState("");
  const say = (name: string) => (r: Outcome<object>) => setLast(`${name}: ${JSON.stringify(r)}`);
  const sure = (lines: string[]) => window.confirm(lines.join("\n\n"));
  const key = invoice || state.view?.invoices[0]?.invoiceKey || "";

  const pay = async (withReference: boolean) => {
    const q = actions.quotePay(key, { withReference });
    if (!q.ok) return say("quotePay")(q);
    // the quote the person was shown goes back with the confirmation: the workspace refuses it if the wallet or anything else moved
    if (sure(q.quote.lines)) say("pay")(withReference ? await actions.payWithReference(key, { confirmed: true, quote: q.quote }) : await actions.payPlain(key, q.quote.amount, { confirmed: true, quote: q.quote }));
  };
  const bind = async () => {
    const q = actions.quoteBindPayer();
    if (!q.ok) return say("quoteBindPayer")(q);
    if (sure(q.quote.lines)) say("bindPayer")(await actions.bindPayer({ confirmed: true, quote: q.quote }));
  };
  const anchorIt = async () => {
    const q = actions.quoteAnchor();
    if (!q.ok) return say("quoteAnchor")(q);
    if (sure(q.quote.lines)) say("anchor")(await actions.anchor({ confirmed: true, quote: q.quote }));
  };

  return (
    <main>
      <h1>Workspace debug</h1>
      <p>
        <button onClick={async () => say("connect")(await actions.connect())}>Connect</button>{" "}
        <button onClick={() => say("createLedger")(actions.createLedger())}>Create ledger</button>{" "}
        <button onClick={() => actions.reset()}>Reset</button>
      </p>
      <p>
        <input placeholder="ReportAnchor address (only when none is trusted)" value={anchor} onChange={(e) => setAnchor(e.target.value)} size={46} />{" "}
        <button onClick={() => say("setAnchorAddress")(actions.setAnchorAddress(anchor))}>Set</button>
      </p>
      <p>
        <button onClick={async () => say("useSample")(await actions.useSample({ supplierName: "Kestrel Textiles Ltd", supplierWallet: "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71", lines: [{ id: "INV-1", amount: "0.05" }, { id: "INV-2", amount: "0.10" }] }))}>Use sample</button>{" "}
        <select value={key} onChange={(e) => setInvoice(e.target.value)}>
          {state.view?.invoices.map((i) => (
            <option key={i.invoiceKey} value={i.invoiceKey}>{i.endToEndId} ({i.status})</option>
          ))}
        </select>{" "}
        <button onClick={() => pay(true)}>Pay with reference</button> <button onClick={() => pay(false)}>Pay plain</button>
      </p>
      <p>
        <input placeholder="0x tx hash[:logIndex]" value={tx} onChange={(e) => setTx(e.target.value)} size={50} />{" "}
        <button onClick={async () => say("addTransfer")(await actions.addTransfer(tx))}>Add transfer</button>
      </p>
      <p>
        <button onClick={async () => say("refreshPayerBindings")(await actions.refreshPayerBindings())}>Read bindings</button> <button onClick={bind}>Bind payer</button>{" "}
        <button onClick={async () => say("buildReport")(await actions.buildReport())}>Build report</button> <button onClick={anchorIt}>Anchor</button>{" "}
        <button onClick={async () => say("verify")(await actions.verify())}>Verify</button> <button onClick={() => say("downloadReport")(actions.downloadReport())}>Download</button>{" "}
        <button onClick={() => actions.dismissOperation()}>Dismiss</button>
      </p>
      <h2>Last result</h2>
      <pre>{last}</pre>
      <h2>Operation</h2>
      <pre>{JSON.stringify(state.operation, null, 2)}</pre>
      <h2>Gates</h2>
      <pre>{JSON.stringify(state.gates, null, 2)}</pre>
      <h2>State</h2>
      <pre>{JSON.stringify({ ...state, view: undefined, gates: undefined, operation: undefined }, null, 2)}</pre>
      <h2>Ledger view</h2>
      <pre>{JSON.stringify(state.view, null, 2)}</pre>
    </main>
  );
}
