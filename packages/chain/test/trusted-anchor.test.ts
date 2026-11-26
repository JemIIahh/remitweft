import { describe, expect, it } from "vitest";
import type { Address } from "@remitweft/core";
import { createChainReader, fixtureReader, parseChainFixture, syntheticFixture, type ChainReader } from "../src/index.js";
import { RPC_A, fastOptions, mockNetwork } from "./helpers.js";

const REGISTRY = ("0x" + "aa".repeat(20)) as Address;
const base = { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: 1, transactions: [] };

describe("ChainFixture.trustedAnchor: parseChainFixture", () => {
  it("accepts a lowercase 20-byte hex address and keeps it", () => {
    expect(parseChainFixture({ ...base, trustedAnchor: REGISTRY }).trustedAnchor).toBe(REGISTRY);
  });

  it("is optional: absent stays absent", () => {
    expect(parseChainFixture(base).trustedAnchor).toBeUndefined();
  });

  it("accepts a pin that no anchor/binding mentions (the pinned registry may simply be empty)", () => {
    const f = parseChainFixture({ ...base, trustedAnchor: REGISTRY, anchors: [{ verifier: "0x" + "bb".repeat(20), ledgerId: "0x" + "cc".repeat(32), hashes: {}, latestSeq: 0 }] });
    expect(f.trustedAnchor).toBe(REGISTRY);
  });

  it.each([
    ["a number", 5],
    ["null", null],
    ["an array", [REGISTRY]],
    ["too short", "0x1234"],
    ["too long", "0x" + "aa".repeat(21)],
    ["no 0x prefix", "aa".repeat(20)],
    ["non-hex", "0x" + "zz".repeat(20)],
    ["upper-case", "0x" + "AA".repeat(20)],
    ["mixed-case (checksummed form)", "0x" + "aA".repeat(20)],
    ["empty string", ""],
  ])("rejects trustedAnchor that is %s", (_n, trustedAnchor) => {
    expect(() => parseChainFixture({ ...base, trustedAnchor })).toThrow(/trustedAnchor/);
  });
});

describe("trustedAnchor on the readers", () => {
  const fx = syntheticFixture({ headBlock: 10, transactions: [], trustedAnchor: REGISTRY });

  it("fixtureReader exposes the fixture's pin (lowercase); null when the fixture declares none", () => {
    expect(fixtureReader(fx).trustedAnchor).toBe(REGISTRY);
    expect(fixtureReader(syntheticFixture({ headBlock: 10, transactions: [] })).trustedAnchor).toBeNull();
    expect(fixtureReader(parseChainFixture({ ...base, trustedAnchor: REGISTRY })).trustedAnchor).toBe(REGISTRY);
  });

  it("the live reader is always null: a live chain never tells you whom to trust", () => {
    const net = mockNetwork({ [RPC_A]: {} });
    expect(createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() }).trustedAnchor).toBeNull();
    expect(createChainReader({ fetch: net.fetch }).trustedAnchor).toBeNull();
  });

  it("trust is declared per reader kind: only a fixture reader can carry a pin", () => {
    const pinFrom = (r: ChainReader) => (r.kind === "fixture" ? r.trustedAnchor : null);
    expect(pinFrom(fixtureReader(fx))).toBe(REGISTRY);
    expect(pinFrom(createChainReader({ fetch: mockNetwork({}).fetch }))).toBeNull();
  });

  it("is a readonly property (compile-time only, never called)", () => {
    const _readonly = (r: ChainReader) => {
      // @ts-expect-error trustedAnchor is readonly
      r.trustedAnchor = null;
    };
    void _readonly;
  });
});

describe("syntheticFixture({ trustedAnchor })", () => {
  it("puts the (lower-cased) pin on the fixture, and omits the key when not given", () => {
    const f = syntheticFixture({ headBlock: 1, transactions: [], trustedAnchor: ("0x" + "AB".repeat(20)) as Address });
    expect(f.trustedAnchor).toBe("0x" + "ab".repeat(20));
    expect("trustedAnchor" in syntheticFixture({ headBlock: 1, transactions: [] })).toBe(false);
  });

  it("round-trips through JSON and parseChainFixture", () => {
    const f = syntheticFixture({ headBlock: 1, transactions: [], trustedAnchor: REGISTRY });
    expect(parseChainFixture(JSON.parse(JSON.stringify(f))).trustedAnchor).toBe(REGISTRY);
  });
});
