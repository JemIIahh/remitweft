import { describe, expect, it } from "vitest";
import { createWalletRegistry, type WalletWindow } from "./discovery";
import type { Eip1193Provider } from "./signer";

const fake = (flags: Record<string, unknown> = {}): Eip1193Provider => Object.assign({ request: async () => null }, flags);

function makeWindow(extra: Partial<WalletWindow> = {}) {
  const win = Object.assign(new EventTarget(), extra) as WalletWindow;
  return win;
}

/** A wallet that answers EIP-6963 requests the way real extensions do: synchronously, with a frozen detail. */
function announceOn(win: WalletWindow, info: { uuid: string; name: string; icon: string; rdns: string }, provider: Eip1193Provider) {
  const announce = () => win.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  win.addEventListener("eip6963:requestProvider", announce);
  announce();
}

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

const ICON = "data:image/svg+xml;base64,PHN2Zy8+";

describe("wallet discovery", () => {
  it("lists every EIP-6963 wallet, not just whichever one owns window.ethereum", () => {
    const metamask = fake({ isMetaMask: true });
    const okx = fake({ isOkxWallet: true });
    const win = makeWindow({ ethereum: metamask, okxwallet: okx });
    announceOn(win, { uuid: "u1", name: "MetaMask", icon: ICON, rdns: "io.metamask" }, metamask);
    announceOn(win, { uuid: "u2", name: "OKX Wallet", icon: ICON, rdns: "com.okex.wallet" }, okx);
    const reg = createWalletRegistry(win, memory());
    expect(reg.list().map((w) => w.name)).toEqual(["MetaMask", "OKX Wallet"]);
  });

  it("finds OKX through window.okxwallet even when another wallet owns window.ethereum and nothing announces", () => {
    const metamask = fake({ isMetaMask: true });
    const okx = fake({ isOkxWallet: true });
    const reg = createWalletRegistry(makeWindow({ ethereum: metamask, okxwallet: okx }), memory());
    expect(reg.list().map((w) => [w.name, w.provider])).toEqual([
      ["OKX Wallet", okx],
      ["MetaMask", metamask],
    ]);
  });

  it("puts the QIE wallet first and never lists the same provider twice", () => {
    const qie = fake();
    const reg = createWalletRegistry(makeWindow({ qie, ethereum: qie }), memory());
    expect(reg.list().map((w) => w.name)).toEqual(["QIE Wallet"]);
  });

  it("adds a wallet that announces late, and tells subscribers", () => {
    const win = makeWindow();
    const reg = createWalletRegistry(win, memory());
    let calls = 0;
    reg.subscribe(() => calls++);
    expect(reg.list()).toEqual([]);
    expect(reg.selected()).toBeNull();
    const rabby = fake({ isRabby: true });
    announceOn(win, { uuid: "u3", name: "Rabby Wallet", icon: ICON, rdns: "io.rabby" }, rabby);
    expect(reg.list().map((w) => w.name)).toEqual(["Rabby Wallet"]);
    expect(reg.selected()?.provider).toBe(rabby);
    expect(calls).toBeGreaterThan(0);
  });

  it("uses the wallet the viewer picked, and remembers it across page loads", () => {
    const metamask = fake({ isMetaMask: true });
    const okx = fake({ isOkxWallet: true });
    const store = memory();
    const win = makeWindow({ ethereum: metamask, okxwallet: okx });
    announceOn(win, { uuid: "u1", name: "MetaMask", icon: ICON, rdns: "io.metamask" }, metamask);
    announceOn(win, { uuid: "u2", name: "OKX Wallet", icon: ICON, rdns: "com.okex.wallet" }, okx);
    const reg = createWalletRegistry(win, store);
    expect(reg.selected()?.name).toBe("MetaMask");
    reg.select(reg.list()[1]!.id);
    expect(reg.selected()?.provider).toBe(okx);
    expect(createWalletRegistry(win, store).selected()?.provider).toBe(okx);
  });

  it("ignores a stored choice for a wallet that is no longer installed", () => {
    const store = memory();
    store.setItem("remitweft.wallet", "6963:com.gone.wallet");
    const metamask = fake({ isMetaMask: true });
    const reg = createWalletRegistry(makeWindow({ ethereum: metamask }), store);
    expect(reg.selected()?.provider).toBe(metamask);
  });

  it("shows a wallet's name as plain text and only image data as its icon", () => {
    const win = makeWindow();
    const p = fake();
    announceOn(win, { uuid: "u4", name: "Evil‮\u0007 Wallet" + "x".repeat(80), icon: "javascript:alert(1)", rdns: "x.evil" }, p);
    const [w] = createWalletRegistry(win, memory()).list();
    expect(w!.name).not.toMatch(/[\u0000-\u001f‪-‮]/);
    expect(w!.name.length).toBeLessThanOrEqual(40);
    expect(w!.icon).toBeNull();
  });

  it("ignores announcements without a usable provider", () => {
    const win = makeWindow();
    const reg = createWalletRegistry(win, memory());
    win.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "u5", name: "Broken", icon: ICON, rdns: "x.broken" }, provider: {} } }));
    win.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: null }));
    expect(reg.list()).toEqual([]);
  });
});
