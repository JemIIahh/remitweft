/**
 * Page used ONLY by `pnpm e2e:chain`. It mounts the unstyled WorkspaceDebug page on the real `useWorkspace()` hook and hands the
 * test runner the same controller the hook uses, so the runner drives the exact actions a page would call. It is served by the
 * dev server at /e2e/chain/harness.html and is not part of the production build (only index.html is).
 */
import { createRoot } from "react-dom/client";
import { engine } from "../../src/engine";
import { buildPain001 } from "../../src/engine/sample-pain001";
import { WorkspaceDebug } from "../../src/workspace/WorkspaceDebug";
import { workspaceController } from "../../src/workspace/useWorkspace";

const controller = workspaceController();

/** JSON-safe copy (the runner reads results across the browser boundary) */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x ?? null, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

const phases: string[] = [];
controller.subscribe(() => {
  const op = controller.getSnapshot().state.operation;
  if (!op) return;
  const entry = `${op.id}:${op.kind}:${op.phase.phase}`;
  if (phases.at(-1) !== entry) phases.push(entry);
});

declare global {
  interface Window {
    __e2e: {
      act(name: string, ...args: unknown[]): Promise<unknown>;
      state(): unknown;
      phases: string[];
      reportText(): string | null;
      /** a judge-path scenario session: its report and chain file as text (what the Download buttons would save) and its own verdict */
      judge(id: "S1" | "S2" | "S3" | "S4" | "S5" | "S6"): Promise<{ reportText: string; chainText: string | null; verdict: string }>;
      /** a pain.001.001.09 document with the given UETRs, so the runner knows the references it will pay with */
      pain001(a: { msgId: string; debtor: string; creditor: string; rows: Array<{ id: string; uetr: string; amount: string }> }): string;
    };
    __walletLog?: Array<{ method: string }>;
  }
}

window.__e2e = {
  async act(name, ...args) {
    const actions = controller.getSnapshot().actions as unknown as Record<string, (...a: unknown[]) => unknown>;
    const fn = actions[name];
    if (typeof fn !== "function") throw new Error(`no such action: ${name}`);
    return plain(await fn(...args));
  },
  state: () => plain(controller.getSnapshot().state),
  phases,
  reportText: () => controller.getSnapshot().actions.reportText(),
  async judge(id) {
    const s = await engine.open(id);
    const v = await s.verify();
    return { reportText: `${JSON.stringify(s.report(), null, 2)}\n`, chainText: s.chainFixtureText(), verdict: v.verdict };
  },
  pain001: (a) =>
    buildPain001({
      msgId: a.msgId,
      debtorName: "E2E Treasury",
      debtorWallet: a.debtor,
      createdAt: new Date().toISOString(),
      groups: [{ pmtInfId: `P-${a.msgId}`, rows: a.rows.map((r) => ({ pmtInfId: `P-${a.msgId}`, endToEndId: r.id, uetr: r.uetr, creditorName: "Kestrel Textiles Ltd", creditorWallet: a.creditor, amount: BigInt(r.amount) })) }],
    }),
};

createRoot(document.getElementById("root")!).render(<WorkspaceDebug />);
