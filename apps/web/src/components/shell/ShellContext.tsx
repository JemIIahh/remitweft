import { createContext, useContext, useEffect, type ReactNode } from "react";
import type { ImportResult } from "../../engine";
import type { TrustedAnchorInfo } from "../../lib/anchor";
import type { Wallet } from "./useWallet";

/** What the data on the page is: a labelled local fixture, QIE mainnet, or no ledger at all. */
export type ShellMode = "fixture" | "mainnet" | "none";

export type ImportHandler = (xml: string, opts?: { source?: "sample" | "uploaded" }) => Promise<ImportResult>;

/** What a page adds to the import window: a ready-made sample file, or something of its own under the drop area. */
export interface ImportOffer {
  sampleXml?: string;
  extra?: () => ReactNode;
}

export interface Shell {
  mode: ShellMode;
  setMode(mode: ShellMode): void;
  /** The page's ledger takes imported instructions through this, and may offer a sample file or a form of its own. Null: the page has no ledger. */
  setImportHandler(handler: ImportHandler | null, offer?: ImportOffer): void;
  openImport(): void;
  wallet: Wallet;
  openWallet(): void;
  /**
   * The registry the page's ledger is anchored to, when the page has one of its own (a live
   * ledger may carry an address its owner supplied). Null: the one this build trusts.
   */
  setAnchor(anchor: TrustedAnchorInfo | null): void;
}

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell must be used inside the app shell");
  return shell;
}

/** Says what the page's data is, for the top bar's pill, while the page is shown. */
export function useShellMode(mode: ShellMode): void {
  const { setMode } = useShell();
  useEffect(() => {
    setMode(mode);
    return () => setMode("none");
  }, [mode, setMode]);
}

/** Says which registry the page's ledger is anchored to, for the sidebar's pinned facts, while the page is shown. */
export function useShellAnchor(address: string | null, trust: TrustedAnchorInfo["trust"]): void {
  const { setAnchor } = useShell();
  useEffect(() => {
    setAnchor({ address: address as TrustedAnchorInfo["address"], trust });
    return () => setAnchor(null);
  }, [address, trust, setAnchor]);
}

/** Gives the top bar's "Import pain.001" this page's ledger to import into (and a sample to offer), while the page is shown. */
export function useImportHandler(handler: ImportHandler | null, sampleXml?: string, extra?: () => ReactNode): void {
  const { setImportHandler } = useShell();
  useEffect(() => {
    setImportHandler(handler, { ...(sampleXml ? { sampleXml } : {}), ...(extra ? { extra } : {}) });
    return () => setImportHandler(null);
  }, [handler, sampleXml, extra, setImportHandler]);
}

export type { ReactNode };
