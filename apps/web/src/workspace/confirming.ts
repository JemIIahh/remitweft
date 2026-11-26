/**
 * TEST SUPPORT ONLY (never imported by the app): the workspace's actions with the confirm step filled in.
 *
 * The money actions need the quote the person was shown (`{ confirmed: true, quote }`). Most tests are about something else (what
 * a payment does, what a report says), so they use this wrapper: wherever a call says `{ confirmed: true }` and brings no quote it
 * asks for a fresh one first and passes it back, exactly as the UI does. A test about the confirm step itself uses the plain
 * actions, so it sees the real refusals.
 *
 * `anchor()` is the one convenience beyond that: with no report built, the wrapper builds one first (the real action never does).
 */
import type { WorkspaceActions } from "./api";
import type { WorkspaceController } from "./controller";

export function confirming(c: WorkspaceController): WorkspaceActions {
  const raw = () => c.getSnapshot().actions;
  const a = raw();
  return {
    ...a,
    async payWithReference(invoiceKey, opts) {
      if (opts?.confirmed !== true || opts.quote) return raw().payWithReference(invoiceKey, opts);
      const q = raw().quotePay(invoiceKey, { withReference: true, ...(opts.amount !== undefined ? { amount: opts.amount } : {}) });
      if (!q.ok) return q;
      return raw().payWithReference(invoiceKey, { ...opts, quote: q.quote });
    },
    async payPlain(invoiceKey, amount, opts) {
      if (opts?.confirmed !== true || opts.quote) return raw().payPlain(invoiceKey, amount, opts);
      const q = raw().quotePay(invoiceKey, { withReference: false, amount });
      if (!q.ok) return q;
      return raw().payPlain(invoiceKey, amount, { ...opts, quote: q.quote });
    },
    async bindPayer(opts) {
      if (opts?.confirmed !== true || opts.quote) return raw().bindPayer(opts);
      const q = raw().quoteBindPayer();
      if (!q.ok) return q;
      return raw().bindPayer({ ...opts, quote: q.quote });
    },
    async anchor(opts) {
      if (opts?.quote) return raw().anchor(opts);
      if (!c.getSnapshot().state.reportDraft) {
        const built = await raw().buildReport();
        if (!built.ok) return built;
      }
      const q = raw().quoteAnchor();
      if (!q.ok) return q;
      return raw().anchor({ confirmed: true, quote: q.quote });
    },
  };
}
