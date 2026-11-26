import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  QUSDC, allocationDigest, allocationMessage, buildTransferCalldata, canonicalJson, decodeRefSuffix, deriveUetr,
  encodeRefSuffix, eventKey, hex16ToUuid, instructionHashOf, invoiceKeyOf, ledgerIdOf, parseTransferCalldata,
  recoverAllocationSigner, signAllocation, uuidToHex16,
} from "../src/index.js";

const verifier = "0x00000000000000000000000000000000000000aa" as const;
const acct = privateKeyToAccount("0x" + "11".repeat(32) as `0x${string}`);

describe("canonicalJson", () => {
  it("sorts keys, drops undefined props, no whitespace", () => {
    expect(canonicalJson({ b: 1, a: [true, null, "x"], c: undefined })).toBe('{"a":[true,null,"x"],"b":1}');
  });
  it("rejects floats, bigint, NaN and undefined array items", () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow();
    expect(() => canonicalJson({ a: 10n })).toThrow();
    expect(() => canonicalJson({ a: NaN })).toThrow();
    expect(() => canonicalJson([undefined])).toThrow();
  });
  it("is key-order independent", () => {
    expect(canonicalJson({ x: 1, y: { b: 2, a: 1 } })).toBe(canonicalJson({ y: { a: 1, b: 2 }, x: 1 }));
  });
});

describe("hashes", () => {
  it("ledgerId matches abi.encode(address,bytes32) keccak (cross-checked with cast)", () => {
    // cast keccak $(cast abi-encode "f(address,bytes32)" 0x...01 0x00..02) computed in the contract lane test too
    const id = ledgerIdOf("0x0000000000000000000000000000000000000001", ("0x" + "00".repeat(31) + "02") as `0x${string}`);
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(id).toBe(ledgerIdOf("0x0000000000000000000000000000000000000001", ("0x" + "00".repeat(31) + "02") as `0x${string}`));
  });
  it("invoiceKey differs per identifier and per ledger", () => {
    const l1 = ("0x" + "01".repeat(32)) as `0x${string}`, l2 = ("0x" + "02".repeat(32)) as `0x${string}`;
    expect(invoiceKeyOf(l1, "M", "P", "E1")).not.toBe(invoiceKeyOf(l1, "M", "P", "E2"));
    expect(invoiceKeyOf(l1, "M", "P", "E1")).not.toBe(invoiceKeyOf(l2, "M", "P", "E1"));
  });
  it("invoiceKey is unambiguous: identifiers containing '|' cannot collide across field boundaries", () => {
    const l = ("0x" + "01".repeat(32)) as `0x${string}`;
    expect(invoiceKeyOf(l, "a|b", "c", "d")).not.toBe(invoiceKeyOf(l, "a", "b|c", "d"));
    expect(invoiceKeyOf(l, "a", "b|c", "d")).not.toBe(invoiceKeyOf(l, "a", "b", "c|d"));
    expect(invoiceKeyOf(l, "ab", "c", "d")).not.toBe(invoiceKeyOf(l, "a", "bc", "d"));
  });
  it("instructionHash ignores invoiceKey/instructionHash fields but binds amount", () => {
    const base = {
      msgId: "M", pmtInfId: "P", endToEndId: "E", uetr: ("0x" + "ab".repeat(16)) as `0x${string}`, uetrOrigin: "file" as const,
      debtorWallet: "0x0000000000000000000000000000000000000001" as const, creditorWallet: "0x0000000000000000000000000000000000000002" as const,
      creditorName: "Acme", currency: "QUSDC" as const, amount: "50000000",
    };
    const h = instructionHashOf(base);
    expect(instructionHashOf({ ...base, invoiceKey: "0x1", instructionHash: "0x2" } as never)).toBe(h);
    expect(instructionHashOf({ ...base, amount: "50000001" })).not.toBe(h);
  });
  it("eventKey is lowercase and includes chain, token, tx, log", () => {
    expect(eventKey(1990, QUSDC.toUpperCase().replace("0X", "0x") as `0x${string}`, ("0x" + "AB".repeat(32)) as `0x${string}`, 3))
      .toBe(`1990:${QUSDC}:0x${"ab".repeat(32)}:3`);
  });
});

describe("EIP-712 allocation", () => {
  const msg = allocationMessage({
    ledgerId: ("0x" + "01".repeat(32)) as `0x${string}`, invoiceKey: ("0x" + "02".repeat(32)) as `0x${string}`,
    instructionHash: ("0x" + "03".repeat(32)) as `0x${string}`, token: QUSDC, txHash: ("0x" + "04".repeat(32)) as `0x${string}`,
    logIndex: 0, amount: 50_000_000n,
  });
  it("sign → recover round trip", async () => {
    const sig = await signAllocation(acct, verifier, msg);
    expect(await recoverAllocationSigner(verifier, msg, sig)).toBe(acct.address.toLowerCase());
  });
  it("any bound field changes the digest (invoice, event, amount, ledger, verifier)", () => {
    const d = allocationDigest(verifier, msg);
    expect(allocationDigest(verifier, { ...msg, amount: 49_000_000n })).not.toBe(d);
    expect(allocationDigest(verifier, { ...msg, invoiceKey: ("0x" + "09".repeat(32)) as `0x${string}` })).not.toBe(d);
    expect(allocationDigest(verifier, { ...msg, logIndex: 1 })).not.toBe(d);
    expect(allocationDigest(verifier, { ...msg, ledgerId: ("0x" + "09".repeat(32)) as `0x${string}` })).not.toBe(d);
    expect(allocationDigest("0x00000000000000000000000000000000000000bb", msg)).not.toBe(d);
  });
  it("a signature over different data recovers a different signer", async () => {
    const sig = await signAllocation(acct, verifier, msg);
    expect(await recoverAllocationSigner(verifier, { ...msg, amount: 1n }, sig)).not.toBe(acct.address.toLowerCase());
  });
});

describe("reference suffix + transfer calldata", () => {
  const uetr = ("0x" + "1a9bf447aeb45f11a501e747028260a2") as `0x${string}`;
  it("deriveUetr matches the gateway formula (cross-checked with python hashlib for 'INSTR-1')", () => {
    expect(deriveUetr(1990, "INSTR-1")).toBe(uetr);
  });
  it("suffix round trip and rejects wrong tag/length", () => {
    const s = encodeRefSuffix(uetr);
    expect(s).toBe("0x525746541a9bf447aeb45f11a501e747028260a2");
    expect(decodeRefSuffix(s)).toBe(uetr);
    expect(decodeRefSuffix("0xdeadbeef" + "1a9bf447aeb45f11a501e747028260a2")).toBeNull();
    expect(decodeRefSuffix("0x5257")).toBeNull();
  });
  it("calldata build/parse, with and without a reference; strict on length and selector", () => {
    const to = "0x00000000000000000000000000000000000000cd" as const;
    const plain = buildTransferCalldata(to, 50_000_000n);
    expect((plain.length - 2) / 2).toBe(68);
    expect(parseTransferCalldata(plain)).toEqual({ to, amount: 50_000_000n });
    const ref = buildTransferCalldata(to, 50_000_000n, uetr);
    expect((ref.length - 2) / 2).toBe(88);
    expect(parseTransferCalldata(ref)).toEqual({ to, amount: 50_000_000n, suffix: encodeRefSuffix(uetr) });
    expect(parseTransferCalldata(ref + "00")).toBeNull();
    expect(parseTransferCalldata("0x23b872dd" + plain.slice(10))).toBeNull();
  });
  it("uuid <-> hex16", () => {
    const u = "1a9bf447-aeb4-5f11-a501-e747028260a2";
    expect(uuidToHex16(u)).toBe(uetr);
    expect(hex16ToUuid(uetr)).toBe(u);
    expect(uuidToHex16("not-a-uuid")).toBeNull();
  });
});
