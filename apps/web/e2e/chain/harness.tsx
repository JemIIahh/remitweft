/**
 * Page used ONLY by `pnpm e2e:chain`. It mounts the unstyled WorkspaceDebug page on the real `useWorkspace()` hook and hands the
 * test runner the same controller the hook uses, so the runner drives the exact actions a page would call. It is served by the
 * dev server at /e2e/chain/harness.html and is not part of the production build (only index.html is).
 */
import { createRoot } from "react-dom/client";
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
};

createRoot(document.getElementById("root")!).render(<WorkspaceDebug />);
