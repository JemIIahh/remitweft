import { CHAIN_ID } from "@remitweft/core";
import { checksum } from "../../lib/format";
import { DialogHead, DotChip, Hash, Icon, Notice, PRIMARY, SECONDARY, useDialog } from "../ui";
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
        <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker="Wallet" title={wallet.state === "ready" ? "Connected" : "Connect a wallet"} titleId="wallet-title" onClose={onClose}>
            A treasury signer uses a wallet to sign which invoice a transfer paid. It is a typed-data signature: no transaction, no gas.
          </DialogHead>
          <div className="grid grid-cols-1 gap-4 overflow-y-auto px-5 py-5 sm:px-7" data-testid="wallet-state" data-state={wallet.state}>
            {wallet.state === "checking" ? <span aria-hidden="true" className="skeleton block h-16" /> : null}

            {wallet.state === "none" ? (
              <Notice icon="wallet">
                <p className="font-medium">No wallet in this browser.</p>
                <p className="mt-1 text-muted">
                  The demo needs none: it signs with a labelled fixture key. To sign on your own ledger, install a wallet that supports QIE Mainnet (chain {CHAIN_ID}), then reload.
                </p>
              </Notice>
            ) : null}

            {wallet.state === "disconnected" ? (
              <Notice icon="wallet">
                <p className="font-medium">A wallet is here, and not connected.</p>
                <p className="mt-1 text-muted">Connecting shares your address with this page and nothing else.</p>
              </Notice>
            ) : null}

            {wallet.state === "wrong-network" ? (
              <Notice tone="hint" icon="alert">
                <p className="font-medium">Wrong network.</p>
                <p className="mt-1 text-muted">
                  Your wallet is on chain {wallet.chainId}. Allocations are signed for QIE Mainnet, chain {CHAIN_ID}.
                </p>
              </Notice>
            ) : null}

            {wallet.state === "ready" ? (
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-raised p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <DotChip dot="bg-chain">QIE Mainnet · {CHAIN_ID}</DotChip>
                </div>
                <Hash value={checksum(wallet.address)} label="your address" full />
              </div>
            ) : null}

            {fixture && wallet.state !== "checking" ? (
              <p className="text-[13px] leading-relaxed text-muted">
                The ledgers on this page are local fixtures. Only the labelled demo signer is authorized on them, so a signature from a real wallet is refused there.
              </p>
            ) : null}

            {error ? (
              <Notice tone="bad" icon="alert">
                {error}
              </Notice>
            ) : null}
          </div>
          <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-7">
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
