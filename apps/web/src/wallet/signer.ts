/**
 * Signing adapters for treasury allocations (EIP-712 `Allocation`, SPEC §5).
 *
 *  - injectedSigner(): the viewer's wallet through EIP-1193 (`window.qie ?? window.ethereum`).
 *    Asks for accounts, makes sure the wallet is on QIE mainnet (1990), then eth_signTypedData_v4.
 *  - demoSigner(): a local viem account from a PUBLIC throwaway key. Only offered in local-fixture mode.
 *
 * Both return the same shape so the Session never cares which one signed.
 */
import { getAddress, type Address, type Hex } from "viem";
import {
  CHAIN_ID,
  EXPLORER_URL,
  RPC_URLS,
  allocationTypes,
  domainFor,
  recoverAllocationSigner,
  signAllocation as signWithLocalAccount,
  type AllocationMessage,
} from "@remitweft/core";
import { accounts } from "@remitweft/core/testkit";
import { legacyName, walletRegistry } from "./discovery";

export interface TypedAllocation {
  /** ReportAnchor contract = EIP-712 verifyingContract */
  verifier: Address;
  message: AllocationMessage;
}

export interface AllocationSigner {
  kind: "injected" | "demo";
  label: string;
  /** lowercase address once connected, else null */
  address: Address | null;
  connect(): Promise<Address>;
  signAllocation(t: TypedAllocation): Promise<{ signer: Address; signature: Hex }>;
}

/** Minimal EIP-1193 provider surface. */
export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  /** most wallets emit "accountsChanged" and "chainChanged" */
  on?(event: string, handler: () => void): void;
  removeListener?(event: string, handler: () => void): void;
}

/** A name for the page to show: the name the wallet announced, else what its flags say it is. */
export function providerNameOf(provider: Eip1193Provider | null): string | null {
  if (!provider) return null;
  const known = walletRegistry()?.list().find((w) => w.provider === provider);
  if (known) return known.name;
  const w = (typeof window === "undefined" ? undefined : window) as (Window & { qie?: unknown }) | undefined;
  if (w?.qie && w.qie === provider) return "QIE Wallet";
  return legacyName(provider);
}

export type WalletErrorCode = "no-wallet" | "wrong-network" | "account-changed" | "rejected" | "unknown";

export class WalletError extends Error {
  constructor(
    public readonly code: WalletErrorCode,
    /** one plain sentence for the UI */
    public readonly plain: string,
  ) {
    super(plain);
    this.name = "WalletError";
  }
}

export const QIE_CHAIN_HEX = "0x" + CHAIN_ID.toString(16); // 0x7c6
export const QIE_CHAIN_PARAMS = {
  chainId: QIE_CHAIN_HEX,
  chainName: "QIE Mainnet",
  rpcUrls: [RPC_URLS[0]],
  blockExplorerUrls: [EXPLORER_URL],
  nativeCurrency: { name: "QIE", symbol: "QIE", decimals: 18 },
} as const;

/**
 * The public throwaway key behind the demo signer: the engine testkit's `treasury` account, owner and authorized signer
 * of every fixture ledger. Anyone can derive it; it must never hold value.
 */
const demoAccount = accounts.treasury;
export const DEMO_SIGNER_ADDRESS = demoAccount.address.toLowerCase() as Address;
export const DEMO_SIGNER_LABEL = "Demo signer — local fixture key";

/** The wallet the viewer picked (OKX, MetaMask, the QIE wallet…), else the first one installed, else null. */
export function getInjectedProvider(): Eip1193Provider | null {
  return walletRegistry()?.selected()?.provider ?? null;
}

const isUserRejection = (e: unknown) => {
  const x = e as { code?: number; message?: string } | null;
  return x?.code === 4001 || x?.code === -32003 || /user (rejected|denied)|rejected the request/i.test(x?.message ?? "");
};

export type WalletState =
  | { state: "none" }
  | { state: "disconnected" }
  | { state: "wrong-network"; chainId: number; address: Address | null }
  | { state: "ready"; address: Address };

/** Non-prompting look at the wallet, for the dialog's status line. Never opens a wallet popup. */
export async function probeWallet(provider: Eip1193Provider | null = getInjectedProvider()): Promise<WalletState> {
  if (!provider) return { state: "none" };
  try {
    const [accounts, chainHex] = await Promise.all([
      provider.request({ method: "eth_accounts" }) as Promise<string[]>,
      provider.request({ method: "eth_chainId" }) as Promise<string>,
    ]);
    const address = accounts[0] ? (accounts[0].toLowerCase() as Address) : null;
    const chainId = Number(BigInt(chainHex));
    if (!address) return { state: "disconnected" };
    if (chainId !== CHAIN_ID) return { state: "wrong-network", chainId, address };
    return { state: "ready", address };
  } catch {
    return { state: "disconnected" };
  }
}

/**
 * What the wallet says RIGHT NOW: its selected account and its network, asked fresh (`eth_accounts` never opens a prompt). A
 * wallet that doesn't answer, or answers with something that isn't an account / a chain id, reads as `null`, never as a match.
 */
export async function readWalletNow(provider: Eip1193Provider): Promise<{ account: Address | null; chainId: number | null }> {
  let chain: unknown;
  let accounts: unknown;
  try {
    [chain, accounts] = await Promise.all([provider.request({ method: "eth_chainId" }), provider.request({ method: "eth_accounts" })]);
  } catch {
    return { account: null, chainId: null };
  }
  const chainId = typeof chain === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(chain) ? Number(BigInt(chain)) : null;
  const first = Array.isArray(accounts) ? accounts[0] : undefined;
  const account = typeof first === "string" && /^0x[0-9a-fA-F]{40}$/.test(first) ? (first.toLowerCase() as Address) : null;
  return { account, chainId };
}

/** Switches the wallet to QIE mainnet, adding the network first if the wallet doesn't know it. */
export async function ensureQieChain(provider: Eip1193Provider): Promise<void> {
  const current = Number(BigInt((await provider.request({ method: "eth_chainId" })) as string));
  if (current === CHAIN_ID) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: QIE_CHAIN_HEX }] });
  } catch (e) {
    if (isUserRejection(e)) throw new WalletError("wrong-network", "Your wallet is on another network. Switch to QIE Mainnet (chain 1990) to sign.");
    try {
      await provider.request({ method: "wallet_addEthereumChain", params: [QIE_CHAIN_PARAMS] });
    } catch (e2) {
      if (isUserRejection(e2)) throw new WalletError("wrong-network", "QIE Mainnet wasn't added. Add it (chain 1990) and switch to it to sign.");
      throw new WalletError("unknown", "Your wallet couldn't switch to QIE Mainnet.");
    }
  }
  const after = Number(BigInt((await provider.request({ method: "eth_chainId" })) as string));
  if (after !== CHAIN_ID) throw new WalletError("wrong-network", "Your wallet is still on another network. Switch to QIE Mainnet (chain 1990).");
}

const jsonSafe = (m: AllocationMessage) => ({
  ...m,
  logIndex: String(m.logIndex),
  amount: m.amount.toString(),
  basis: String(m.basis),
});

/**
 * Signs with the viewer's wallet. Given a provider, it always uses that one; without, it uses whichever wallet is picked at
 * the moment it is asked (the viewer can change wallets while a window is open), and forgets an address that belonged to
 * the previous one.
 */
export function injectedSigner(fixed?: Eip1193Provider | null): AllocationSigner {
  let address: Address | null = null;
  let addressFrom: Eip1193Provider | null = null;
  const need = () => {
    const provider = fixed === undefined ? getInjectedProvider() : fixed;
    if (!provider) throw new WalletError("no-wallet", "No wallet found in this browser. Install a wallet that supports QIE, or use the demo signer.");
    if (provider !== addressFrom) address = null;
    return provider;
  };

  const signer: AllocationSigner = {
    kind: "injected",
    label: "Your wallet",
    get address() {
      return address;
    },
    async connect() {
      const p = need();
      let accounts: string[];
      try {
        accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
      } catch (e) {
        if (isUserRejection(e)) throw new WalletError("rejected", "Connection request declined in your wallet.");
        throw new WalletError("unknown", "Your wallet didn't return an account.");
      }
      if (!accounts[0]) throw new WalletError("unknown", "Your wallet didn't return an account.");
      await ensureQieChain(p);
      address = accounts[0].toLowerCase() as Address;
      addressFrom = p;
      return address;
    },
    async signAllocation({ verifier, message }) {
      const p = need();
      const from = address ?? (await signer.connect());
      await ensureQieChain(p);
      const domain = domainFor(verifier);
      const payload = JSON.stringify({
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          ...allocationTypes,
        },
        primaryType: "Allocation",
        domain,
        message: jsonSafe(message),
      });
      let signature: Hex;
      try {
        signature = (await p.request({ method: "eth_signTypedData_v4", params: [getAddress(from), payload] })) as Hex;
      } catch (e) {
        if (isUserRejection(e)) throw new WalletError("rejected", "Signature declined in your wallet. Nothing was recorded.");
        throw new WalletError("unknown", "Your wallet couldn't sign this allocation.");
      }
      // Never trust a wallet's claim about who signed: recover it ourselves.
      const recovered = await recoverAllocationSigner(verifier, message, signature).catch(() => null);
      if (!recovered || recovered !== from) {
        throw new WalletError("unknown", "The wallet returned a signature from a different account than the one connected.");
      }
      return { signer: recovered, signature };
    },
  };
  return signer;
}

export function demoSigner(): AllocationSigner {
  return {
    kind: "demo",
    label: DEMO_SIGNER_LABEL,
    address: DEMO_SIGNER_ADDRESS,
    async connect() {
      return DEMO_SIGNER_ADDRESS;
    },
    async signAllocation({ verifier, message }) {
      const signature = await signWithLocalAccount(demoAccount, verifier, message);
      return { signer: DEMO_SIGNER_ADDRESS, signature };
    },
  };
}

/** One plain sentence for any thrown value. */
export function plainWalletError(e: unknown): string {
  if (e instanceof WalletError) return e.plain;
  return e instanceof Error ? e.message : "Something went wrong with the wallet.";
}
