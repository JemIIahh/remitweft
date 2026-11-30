import { CHAIN_ID } from "@remitweft/core";
import { checksum } from "../../lib/format";
import { DialogHead, DotChip, Hash, INNER, Icon, MICRO, Notice, PRIMARY, SECONDARY, SHEET_BODY, SHEET_FOOT, SHEET_WINDOW, useDialog } from "../ui";
import type { Wallet } from "./useWallet";

/**
 * The wallet, in a window: what it is for, and the one thing to do in each of its states (none in
 * this browser, not connected, on another network, ready). Signing an allocation is an EIP-712
 * signature: it sends no transaction and costs no gas, and the window says so.
 */
export function WalletDialog({ open, onClose, wallet: w, fixture }: { open: boolean; onClose: () => void; wallet: Wallet; fixture: boolean }) {
  const ref = useDialog(open, onClose);
  const { wallet, busy, error } = w;
  return (
    <dialog ref={ref} className="window" aria-labelledby="wallet-title" style={{ "--window-w": "30rem" } as React.CSSProperties}>
      {open ? (
        <div className={SHEET_WINDOW}>
          <DialogHead kicker="Wallet" title={wallet.state === "ready" ? "Connected" : "Connect a wallet"} titleId="wallet-title" onClose={onClose}>
            A treasury signer uses a wallet to sign which invoice a transfer paid. It is a typed-data signature: no transaction, no gas.
          </DialogHead>
          <div className={SHEET_BODY} data-testid="wallet-state" data-state={wallet.state}>
            {wallet.state === "checking" ? <span aria-hidden="true" className="skeleton block h-16" /> : null}

            {wallet.state === "none" ? (
              <Notice icon="wallet">
                <p className="font-bold">No wallet in this browser.</p>
                <p className="mt-1 text-muted">
                  The demo needs none: it signs with a labelled fixture key. To sign on your own ledger, install an EVM wallet (OKX Wallet, MetaMask, Rabby or the QIE wallet), then reload. QIE Mainnet (chain {CHAIN_ID}) is added for you when you connect.
                </p>
              </Notice>
            ) : null}

            {wallet.state === "disconnected" ? (
              <Notice icon="wallet">
                <p className="font-bold">A wallet is here, and not connected.</p>
                <p className="mt-1 text-muted">Connecting shares your address with this page and nothing else.</p>
              </Notice>
            ) : null}

            {wallet.state === "wrong-network" ? (
              <Notice tone="hint" icon="alert">
                <p className="font-bold">Wrong network.</p>
                <p className="mt-1 text-muted">
                  Your wallet is on chain {wallet.chainId}. Allocations are signed for QIE Mainnet, chain {CHAIN_ID}.
                </p>
              </Notice>
            ) : null}

            {w.options.length > 1 && wallet.state !== "checking" ? (
              <div role="radiogroup" aria-labelledby="wallet-choose" className="grid gap-2">
                <p id="wallet-choose" className={MICRO}>
                  Choose a wallet
                </p>
                {w.options.map((o) => {
                  const on = o.id === w.selectedId;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-testid="wallet-option"
                      disabled={busy !== null}
                      onClick={() => w.choose(o.id)}
                      className={`${INNER} flex min-h-12 items-center gap-3 px-4 text-left transition-colors duration-300 hover:border-white/30 motion-reduce:transition-none ${on ? "border-white/40" : ""}`}
                    >
                      {o.icon ? <img src={o.icon} alt="" width={20} height={20} className="size-5 rounded" /> : <Icon name="wallet" size={18} />}
                      <span className="flex-1 font-bold" translate="no">
                        {o.name}
                      </span>
                      <span aria-hidden="true" className={`size-2 rounded-full ${on ? "bg-white" : "border border-white/30"}`} />
                    </button>
                  );
                })}
              </div>
            ) : null}

            {wallet.state === "ready" ? (
              <dl className={`${INNER} px-6 py-2`}>
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
                  <dt className={MICRO}>Wallet</dt>
                  <dd className="font-bold" translate="no">
                    {w.options.find((o) => o.id === w.selectedId)?.name ?? "Browser wallet"}
                  </dd>
                </div>
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule py-3">
                  <dt className={MICRO}>Network</dt>
                  <dd>
                    <DotChip dot="bg-chain">QIE Mainnet, chain {CHAIN_ID}</DotChip>
                  </dd>
                </div>
                <div className="grid grid-cols-1 gap-3 border-t border-rule py-4">
                  <dt className={MICRO}>Your address</dt>
                  <dd>
                    <Hash value={checksum(wallet.address)} label="your address" full />
                  </dd>
                </div>
              </dl>
            ) : null}

            {fixture && wallet.state !== "checking" ? (
              <p className="text-sm leading-relaxed text-muted">
                The ledgers on this page are local fixtures. Only the labelled demo signer is authorized on them, so a signature from a real wallet is refused there.
              </p>
            ) : null}

            {error ? (
              <Notice tone="bad" icon="alert">
                {error}
              </Notice>
            ) : null}
          </div>
          <footer className={SHEET_FOOT}>
            <button type="button" className={SECONDARY} onClick={onClose}>
              Close
            </button>
            {wallet.state === "disconnected" ? (
              <button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => void w.connect()}>
                <Icon name="wallet" size={14} />
                {busy === "connect" ? "Waiting for the wallet…" : "Connect wallet"}
              </button>
            ) : null}
            {wallet.state === "wrong-network" ? (
              <button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => void w.switchNetwork()}>
                {busy === "switch" ? "Waiting for the wallet…" : "Switch to QIE Mainnet"}
              </button>
            ) : null}
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
