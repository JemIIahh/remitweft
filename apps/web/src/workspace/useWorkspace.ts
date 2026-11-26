/**
 * The hook the "Your ledger" pages use: `const { state, actions } = useWorkspace()`. One workspace for the whole page, backed by the
 * injected wallet (window.qie, else window.ethereum), the shared QIE RPC connection and localStorage for the draft.
 */
import { useEffect, useSyncExternalStore } from "react";
import { sharedLiveChain } from "../engine/rpc";
import { getInjectedProvider } from "../wallet/signer";
import type { Workspace } from "./api";
import { createWorkspace, type WorkspaceController } from "./controller";

/** `window.localStorage` can throw on access (blocked site data, some sandboxes). The workspace guards every call too. */
function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

let controller: WorkspaceController | null = null;

/** the page's workspace (also for non-React callers and the debug page) */
export function workspaceController(): WorkspaceController {
  return (controller ??= createWorkspace({ provider: getInjectedProvider, chain: sharedLiveChain(), storage: safeStorage() }));
}

export function useWorkspace(): Workspace {
  const c = workspaceController();
  const w = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
  useEffect(() => c.init(), [c]);
  return w;
}
