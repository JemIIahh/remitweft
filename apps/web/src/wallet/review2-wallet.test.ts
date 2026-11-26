/**
 * review2 F6 (wallet), INVERTED: the review's PoC passed while eth_sendTransaction carried no chainId and the chain was checked only
 * once. Now every request pins chainId 1990 and the wallet is asked which chain it is on right before the request goes out.
 */
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { sendTransaction } from "./chain";
import { ensureQieChain, type Eip1193Provider } from "./signer";

const FROM = ("0x" + "11".repeat(20)) as Address;
const TO = ("0x" + "22".repeat(20)) as Address;

describe("review2 F6: eth_sendTransaction pins chainId 1990", () => {
  it("every transaction request carries chainId 0x7c6, so an EIP-1193 wallet that moved to another chain refuses it", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const provider: Eip1193Provider = {
      request: async ({ method, params }) => {
        if (method === "eth_chainId") return "0x7c6";
        if (method === "eth_accounts") return [FROM];
        if (method === "eth_sendTransaction") {
          sent.push((params as Array<Record<string, unknown>>)[0]!);
          return "0x" + "ab".repeat(32);
        }
        throw new Error(method);
      },
    };
    await ensureQieChain(provider);
    await sendTransaction(provider, { from: FROM, to: TO, data: "0xa9059cbb" as Hex });
    expect(sent[0]).toHaveProperty("chainId", "0x7c6");
  });

  it("the chain is read again immediately before the send: a network switch right after the first check sends NOTHING", async () => {
    let chain = "0x7c6";
    const sent: Array<Record<string, unknown>> = [];
    const provider: Eip1193Provider = {
      request: async ({ method, params }) => {
        if (method === "eth_chainId") {
          const now = chain;
          chain = "0x1"; // the wallet moves to another network right after answering
          return now;
        }
        if (method === "eth_accounts") return [FROM];
        if (method === "eth_sendTransaction") {
          sent.push((params as Array<Record<string, unknown>>)[0]!);
          return "0x" + "ab".repeat(32);
        }
        throw new Error(method);
      },
    };
    await ensureQieChain(provider); // what LedgerWorkspace.sendAndConfirm used to do, alone
    await expect(sendTransaction(provider, { from: FROM, to: TO, data: "0xa9059cbb" as Hex })).rejects.toMatchObject({ code: "wrong-network" });
    expect(sent).toEqual([]);
    expect(chain).toBe("0x1");
  });
});
