import { describe, expect, it } from "vitest";
import { allocationMessage, recoverAllocationSigner } from "@remitweft/core";
import { DEMO_SIGNER_ADDRESS, QIE_CHAIN_HEX, QIE_CHAIN_PARAMS, WalletError, demoSigner, injectedSigner, probeWallet, type Eip1193Provider } from "./signer";

const VERIFIER = "0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b" as const;
const message = allocationMessage({
  ledgerId: ("0x" + "11".repeat(32)) as `0x${string}`,
  invoiceKey: ("0x" + "22".repeat(32)) as `0x${string}`,
  instructionHash: ("0x" + "33".repeat(32)) as `0x${string}`,
  token: "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
  txHash: ("0x" + "44".repeat(32)) as `0x${string}`,
  logIndex: 0,
  amount: 50_000_000n,
});

function fakeWallet(opts: { chain: string; accounts?: string[]; rejectSign?: boolean; knowsQie?: boolean }) {
  const calls: Array<{ method: string; params?: unknown }> = [];
  let chain = opts.chain;
  const provider: Eip1193Provider = {
    async request({ method, params }) {
      calls.push({ method, params });
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return opts.accounts ?? ["0x00000000000000000000000000000000000000AA"];
        case "eth_chainId":
          return chain;
        case "wallet_switchEthereumChain":
          if (!opts.knowsQie) throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
          chain = QIE_CHAIN_HEX;
          return null;
        case "wallet_addEthereumChain":
          chain = QIE_CHAIN_HEX;
          return null;
        case "eth_signTypedData_v4":
          if (opts.rejectSign) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          return "0x" + "00".repeat(65);
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return { provider, calls };
}

describe("demo signer", () => {
  it("signs a real EIP-712 allocation that recovers to its public address", async () => {
    const s = demoSigner();
    expect(s.label).toBe("Demo signer — local fixture key");
    const { signer, signature } = await s.signAllocation({ verifier: VERIFIER, message });
    expect(signer).toBe(DEMO_SIGNER_ADDRESS);
    expect(await recoverAllocationSigner(VERIFIER, message, signature)).toBe(DEMO_SIGNER_ADDRESS);
  });
});

describe("injected signer states", () => {
  it("reports no wallet plainly", async () => {
    const s = injectedSigner(null);
    await expect(s.connect()).rejects.toMatchObject({ code: "no-wallet" });
    expect(await probeWallet(null)).toEqual({ state: "none" });
  });

  it("adds QIE mainnet when the wallet doesn't know it, with the pinned params", async () => {
    const { provider, calls } = fakeWallet({ chain: "0x1" });
    await injectedSigner(provider).connect();
    const add = calls.find((c) => c.method === "wallet_addEthereumChain");
    expect(add?.params).toEqual([QIE_CHAIN_PARAMS]);
    expect(QIE_CHAIN_PARAMS).toMatchObject({ chainId: "0x7c6", rpcUrls: ["https://rpc1mainnet.qie.digital"], blockExplorerUrls: ["https://mainnet.qie.digital"], nativeCurrency: { symbol: "QIE", decimals: 18 } });
  });

  it("probes wrong network without prompting", async () => {
    const { provider, calls } = fakeWallet({ chain: "0x1" });
    expect(await probeWallet(provider)).toMatchObject({ state: "wrong-network", chainId: 1 });
    expect(calls.map((c) => c.method)).not.toContain("eth_requestAccounts");
  });

  it("maps a declined signature to a plain 'rejected' error", async () => {
    const { provider } = fakeWallet({ chain: QIE_CHAIN_HEX, rejectSign: true });
    const s = injectedSigner(provider);
    await s.connect();
    const e = await s.signAllocation({ verifier: VERIFIER, message }).catch((x) => x);
    expect(e).toBeInstanceOf(WalletError);
    expect(e.code).toBe("rejected");
  });

  it("refuses a signature that does not recover to the connected account", async () => {
    const { provider } = fakeWallet({ chain: QIE_CHAIN_HEX });
    const s = injectedSigner(provider);
    await s.connect();
    await expect(s.signAllocation({ verifier: VERIFIER, message })).rejects.toMatchObject({ code: "unknown" });
  });

  it("serialises bigint fields as strings for eth_signTypedData_v4", async () => {
    const { provider, calls } = fakeWallet({ chain: QIE_CHAIN_HEX });
    const s = injectedSigner(provider);
    await s.connect();
    await s.signAllocation({ verifier: VERIFIER, message }).catch(() => undefined);
    const payload = JSON.parse((calls.find((c) => c.method === "eth_signTypedData_v4")!.params as string[])[1]!);
    expect(payload.primaryType).toBe("Allocation");
    expect(payload.domain).toMatchObject({ name: "RemitWeft", version: "1", chainId: 1990, verifyingContract: VERIFIER });
    expect(payload.message.amount).toBe("50000000");
  });
});
