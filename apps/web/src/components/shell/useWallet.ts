import { useCallback, useEffect, useState } from "react";
import { walletRegistry, type WalletOption } from "../../wallet/discovery";
import { ensureQieChain, getInjectedProvider, injectedSigner, plainWalletError, probeWallet, type WalletState } from "../../wallet/signer";

export type WalletView = WalletState | { state: "checking" };

type Listening = { on?: (event: string, handler: () => void) => void; removeListener?: (event: string, handler: () => void) => void };

/**
 * The viewer's wallet, as the top bar shows it: none, not connected, on the wrong network, or
 * ready. It looks without prompting; only `connect` and `switchNetwork` open the wallet.
 *
 * Every installed wallet is offered (EIP-6963, plus the QIE, OKX and `window.ethereum` globals); `choose` picks one, and
 * the whole page then uses that wallet.
 */
export function useWallet() {
  const [wallet, setWallet] = useState<WalletView>({ state: "checking" });
  const [busy, setBusy] = useState<"connect" | "switch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<WalletOption[]>(() => walletRegistry()?.list() ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(() => walletRegistry()?.selected()?.id ?? null);

  const refresh = useCallback(async () => setWallet(await probeWallet()), []);

  // Wallets can announce after the first render; a pick changes which wallet the page talks to.
  useEffect(() => {
    const registry = walletRegistry();
    if (!registry) return;
    const sync = () => {
      setOptions(registry.list());
      setSelectedId(registry.selected()?.id ?? null);
    };
    sync();
    return registry.subscribe(sync);
  }, []);

  // Watch the picked wallet's account and network.
  useEffect(() => {
    void refresh();
    const provider = getInjectedProvider() as (Listening & object) | null;
    if (!provider?.on) return;
    const onChange = () => void refresh();
    provider.on("accountsChanged", onChange);
    provider.on("chainChanged", onChange);
    return () => {
      provider.removeListener?.("accountsChanged", onChange);
      provider.removeListener?.("chainChanged", onChange);
    };
  }, [refresh, selectedId]);

  const choose = useCallback((id: string) => {
    setError(null);
    walletRegistry()?.select(id);
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    setBusy("connect");
    try {
      await injectedSigner().connect();
    } catch (e) {
      setError(plainWalletError(e));
    }
    setBusy(null);
    await refresh();
  }, [refresh]);

  const switchNetwork = useCallback(async () => {
    setError(null);
    setBusy("switch");
    const provider = getInjectedProvider();
    try {
      if (provider) await ensureQieChain(provider);
    } catch (e) {
      setError(plainWalletError(e));
    }
    setBusy(null);
    await refresh();
  }, [refresh]);

  return { wallet, busy, error, options, selectedId, choose, connect, switchNetwork, refresh, clearError: () => setError(null) };
}

export type Wallet = ReturnType<typeof useWallet>;
