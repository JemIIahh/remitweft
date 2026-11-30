/**
 * Which browser wallets are installed, and which one the viewer picked.
 *
 * Wallets announce themselves through EIP-6963 (`eip6963:announceProvider`), so OKX, MetaMask, Rabby and the rest can sit
 * side by side without fighting over `window.ethereum`. Older wallets that don't announce are still found through their
 * globals: `window.qie` (the QIE wallet), `window.okxwallet`, and `window.ethereum`. The same provider is never listed
 * twice, and the QIE wallet, when present, comes first.
 *
 * The viewer's pick is remembered in localStorage under `remitweft.wallet`. A pick for a wallet that is no longer
 * installed is ignored, and the first wallet in the list is used instead.
 */
import type { Eip1193Provider } from "./signer";

export interface WalletOption {
  /** stable across page loads: `6963:<rdns>` for an announced wallet, `legacy:<global>` otherwise */
  id: string;
  /** plain text, at most 40 characters */
  name: string;
  /** an image data URI, or null; never any other URL */
  icon: string | null;
  provider: Eip1193Provider;
}

export type WalletWindow = EventTarget & { qie?: unknown; okxwallet?: unknown; ethereum?: unknown };
type Store = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export interface WalletRegistry {
  list(): WalletOption[];
  /** the picked wallet if it is still installed, else the first one, else null */
  selected(): WalletOption | null;
  select(id: string): void;
  subscribe(listener: () => void): () => void;
}

const STORAGE_KEY = "remitweft.wallet";
const MAX_NAME = 40;

const isProvider = (p: unknown): p is Eip1193Provider => typeof (p as { request?: unknown } | null)?.request === "function";

/** Wallet names come from extensions: strip control and direction-changing characters, and keep them short. */
export function cleanWalletName(raw: unknown, fallback = "Browser wallet"): string {
  const s = typeof raw === "string" ? raw : "";
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "").replace(/\s+/g, " ").trim();
  return (clean || fallback).slice(0, MAX_NAME).trim();
}

/** Only an image data URI is shown as an icon: never a remote URL, never script. */
export function cleanWalletIcon(raw: unknown): string | null {
  return typeof raw === "string" && /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(raw) ? raw : null;
}

/** A name for a provider found through a global, from the flags wallets set on it. */
export function legacyName(provider: unknown): string {
  const f = (provider ?? {}) as Record<string, unknown>;
  if (f.isOkxWallet || f.isOKExWallet) return "OKX Wallet";
  if (f.isRabby) return "Rabby";
  if (f.isCoinbaseWallet) return "Coinbase Wallet";
  if (f.isBraveWallet) return "Brave Wallet";
  if (f.isMetaMask) return "MetaMask";
  return "Browser wallet";
}

export function createWalletRegistry(win: WalletWindow | undefined, store?: Store): WalletRegistry {
  const announced: WalletOption[] = [];
  const listeners = new Set<() => void>();
  let picked: string | null = null;
  try {
    picked = store?.getItem(STORAGE_KEY) ?? null;
  } catch {
    picked = null;
  }

  const notify = () => listeners.forEach((l) => l());

  if (win) {
    win.addEventListener("eip6963:announceProvider", (event) => {
      const detail = (event as CustomEvent).detail as { info?: Record<string, unknown>; provider?: unknown } | null;
      if (!detail || !isProvider(detail.provider)) return;
      const info = detail.info ?? {};
      const key = typeof info.rdns === "string" && info.rdns ? info.rdns : typeof info.uuid === "string" ? info.uuid : "";
      if (!key) return;
      const option: WalletOption = { id: `6963:${key}`, name: cleanWalletName(info.name), icon: cleanWalletIcon(info.icon), provider: detail.provider };
      const at = announced.findIndex((w) => w.id === option.id || w.provider === option.provider);
      if (at >= 0) announced[at] = option;
      else announced.push(option);
      notify();
    });
    win.dispatchEvent(new Event("eip6963:requestProvider"));
  }

  const list = (): WalletOption[] => {
    const out = [...announced];
    const legacy: Array<[string, unknown, string]> = [
      ["legacy:qie", win?.qie, "QIE Wallet"],
      ["legacy:okx", win?.okxwallet, "OKX Wallet"],
      ["legacy:ethereum", win?.ethereum, legacyName(win?.ethereum)],
    ];
    for (const [id, provider, name] of legacy) {
      if (!isProvider(provider)) continue;
      // the same wallet, announced or found twice: keep one entry (some wallets hand out a different object per route)
      if (out.some((w) => w.provider === provider || (name !== "Browser wallet" && w.name === name))) continue;
      out.push({ id, name, icon: null, provider });
    }
    const qie = isProvider(win?.qie) ? win!.qie : null;
    if (qie) {
      const at = out.findIndex((w) => w.provider === qie);
      if (at > 0) out.unshift(...out.splice(at, 1));
    }
    return out;
  };

  return {
    list,
    selected() {
      const all = list();
      return all.find((w) => w.id === picked) ?? all[0] ?? null;
    },
    select(id) {
      picked = id;
      try {
        store?.setItem(STORAGE_KEY, id);
      } catch {
        /* private mode: the pick lasts until reload */
      }
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

let shared: WalletRegistry | null = null;

/** The page's one registry, for the real window. Null outside a browser. */
export function walletRegistry(): WalletRegistry | null {
  if (typeof window === "undefined") return null;
  if (!shared) {
    let store: Store | undefined;
    try {
      store = window.localStorage;
    } catch {
      store = undefined;
    }
    shared = createWalletRegistry(window as unknown as WalletWindow, store);
  }
  return shared;
}
