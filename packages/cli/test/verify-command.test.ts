// The `pnpm verify` line `report build` prints: it names the registry while this build pins none (the verifier needs it,
// and says exit 3), and does not once the workspace names the pinned one (exit 0 is then possible).
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { syntheticFixture } from "@remitweft/chain";
import type { Address } from "@remitweft/core";
import { PAYER, STD_SALT, TEST_VERIFIER, TREASURY, TWO_EQUAL, makeEnv, type Env } from "./helpers.js";

const PINNED = "0x00000000000000000000000000000000000000a1" as Address;
const fx = () => syntheticFixture({ headBlock: 1000, transactions: [] });

async function ledger(pin: Address | null, extra: string[] = []): Promise<Env> {
  const env = makeEnv({ reportAnchor: pin, fixture: fx() });
  const base = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--salt", STD_SALT];
  const r = await env.run(pin === null ? [...base, "--verifier", TEST_VERIFIER, "--mode", "mainnet", ...extra] : [...base, ...extra]);
  expect(r.code, r.err).toBe(0);
  env.write("two.xml", TWO_EQUAL);
  expect((await env.run(["import", "two.xml", "--source", "sample"])).code).toBe(0);
  return env;
}

const build = (env: Env, more: string[] = []) => env.run(["report", "build", "--seq", "1", "--out", "r.json", "--allow-unbound", ...more]);
const verifyLine = (out: string): string => out.split("\n").find((l) => l.startsWith("Then verify: ")) ?? "";

describe("report build prints the verify command with the registry while the build pins nothing", () => {
  it("nothing pinned: --anchor <the workspace's registry>, and it says the registry is not pinned in this build and what exit to expect", async () => {
    const env = await ledger(null);
    const r = await build(env);
    expect(r.code, r.err).toBe(0);
    expect(verifyLine(r.out)).toBe(`Then verify: pnpm verify r.json --anchor ${getAddress(TEST_VERIFIER)}`);
    expect(r.out).toContain("the registry is not pinned in this build");
    expect(r.out).toContain("exits 3");
    const j = (await build(env, ["--force", "--json"])).json();
    expect(j.verifyCommand).toBe(`pnpm verify r.json --anchor ${getAddress(TEST_VERIFIER)}`);
  });

  it("pinned and the workspace names the pinned registry: no --anchor, and no 'not pinned' remark", async () => {
    const env = await ledger(PINNED);
    const r = await build(env);
    expect(r.code, r.err).toBe(0);
    expect(verifyLine(r.out)).toBe("Then verify: pnpm verify r.json");
    expect(r.out).not.toContain("exits 3");
    expect(r.out.split("\n").filter((l) => l.includes("not pinned in this build"))).toEqual([]);
    expect((await build(env, ["--force", "--json"])).json().verifyCommand).toBe("pnpm verify r.json");
  });

  it("a fixture uses the registry recorded in its matching chain file", async () => {
    const env = makeEnv({ reportAnchor: PINNED, fixture: fx() });
    expect((await env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT, "--mode", "local-fixture"])).code).toBe(0);
    const r = await build(env);
    expect(r.code, r.err).toBe(0);
    expect(verifyLine(r.out)).toBe("Then verify: pnpm verify r.json --fixture chain.json");
  });

  it("the path is still one literal argument (hostile --out) and the address is a plain checksum address", async () => {
    const env = await ledger(null);
    const r = await build(env, ["--out", "rep $(touch x).json"]);
    expect(r.code, r.err).toBe(0);
    expect(verifyLine(r.out)).toMatch(/^Then verify: pnpm verify 'rep \$\(touch x\)\.json' --anchor 0x[0-9a-fA-F]{40}$/);
  });
});
