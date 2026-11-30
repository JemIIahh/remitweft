/**
 * Mutation check for what a VALID verdict rests on (REVIEW2 N2): break the exit-code mapping, the pin refusal, the last-line
 * wording or the "is this pass pinned" rule in a copy of src/cli-main.ts / render.ts / verify.ts and the scenario below must
 * notice. Each mutant is a real bundle built from the mutated sources (the files on disk are never touched), built twice: once
 * with nothing pinned and once with the testkit registry pinned. The unmutated bundles must come out clean.
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { LOCAL_DIR } from "./helpers.js";
import { mainnetSmokeReport } from "./mainnet-report.js";
import { mainnetReader } from "./trust-scenarios.js";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = mkdtempSync(join(tmpdir(), "rwv-basis-mutants-"));
/** the bundles are tens of megabytes each: never leave them behind */
afterAll(() => rmSync(OUT, { recursive: true, force: true }));
const PIN = "0x00000000000000000000000000000000000000aa";

interface Mutation { name: string; file: "cli-main" | "render" | "verify"; from: string; to: string }
type RunCli = (argv: string[], io: { stdout: (s: string) => void; stderr: (s: string) => void; env: Record<string, string | undefined>; stdoutIsTTY: boolean; makeLiveReader?: (u: string[]) => unknown }) => Promise<number>;
interface Bundle { runCli: RunCli; isPinnedResult: (r: unknown) => boolean; isLoopbackUrl: (u: string) => boolean }

let n = 0;
async function load(m: Mutation | null, pinned: boolean): Promise<Bundle> {
  const plugin: Plugin = {
    name: "mutate",
    setup(b) {
      b.onLoad({ filter: /[\\/]core[\\/]src[\\/]constants\.ts$/ }, (args) => {
        const text = readFileSync(args.path, "utf8");
        const re = /export const REPORT_ANCHOR: `0x\$\{string\}` \| null = (?:null|"0x[0-9a-f]{40}");/;
        if (!re.test(text)) throw new Error("the REPORT_ANCHOR line in core's constants.ts changed: update the basis mutation harness");
        // the harness decides the pin explicitly (the real build pins the deployed ReportAnchor)
        return { contents: text.replace(re, `export const REPORT_ANCHOR: \`0x\${string}\` | null = ${pinned ? JSON.stringify(PIN) : "null"};`), loader: "ts" };
      });
      b.onLoad({ filter: /[\\/]src[\\/](cli-main|render|verify)\.ts$/ }, (args) => {
        let text = readFileSync(args.path, "utf8");
        if (m && args.path.endsWith(`${m.file}.ts`)) {
          const at = text.indexOf(m.from);
          if (at < 0) throw new Error(`mutation "${m.name}": the text to mutate is no longer in src/${m.file}.ts:\n${m.from}`);
          if (text.indexOf(m.from, at + 1) >= 0) throw new Error(`mutation "${m.name}": the text to mutate occurs more than once; make it unique:\n${m.from}`);
          text = text.slice(0, at) + m.to + text.slice(at + m.from.length);
        }
        return { contents: text, loader: "ts" };
      });
    },
  };
  const out = await build({
    stdin: { contents: 'export { runCli, isLoopbackUrl } from "./src/cli-main.ts"; export { isPinnedResult } from "./src/verify.ts";', resolveDir: PKG, sourcefile: "entry.ts", loader: "ts" },
    bundle: true, format: "esm", platform: "node", write: false, absWorkingDir: PKG, logLevel: "silent", plugins: [plugin],
  });
  const file = join(OUT, `mutant-${n++}.mjs`);
  writeFileSync(file, (out.outputFiles[0] as { text: string }).text);
  return (await import(file)) as Bundle;
}

const work = mkdtempSync(join(tmpdir(), "rwv-basis-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const put = (name: string, text: string) => {
  const p = join(work, name);
  writeFileSync(p, text);
  return p;
};
const fxArgs = (n: string) => [join(LOCAL_DIR, `${n}.report.json`), "--fixture", join(LOCAL_DIR, `${n}.chain.json`)];
const lastLine = (s: string) => s.trimEnd().split("\n").pop() ?? "";

async function cli(b: Bundle, args: string[], live?: ReturnType<typeof mainnetReader>) {
  const out: string[] = [];
  const err: string[] = [];
  let built = 0;
  const code = await b.runCli(args, {
    stdout: (s) => void out.push(s), stderr: (s) => void err.push(s), env: {}, stdoutIsTTY: false,
    makeLiveReader: () => { built++; if (!live) throw new Error("a live reader was built"); return live; },
  });
  return { code, out: out.join(""), err: err.join(""), built };
}

/** everything the exit codes, last lines and flags must do in `pinned` or unpinned builds; empty means it does it */
async function basisProblems(b: Bundle, pinned: boolean): Promise<string[]> {
  const problems: string[] = [];
  const want = (cond: boolean, what: string) => {
    if (!cond) problems.push(`${pinned ? "pinned" : "unpinned"} build: ${what}`);
  };
  const report = mainnetSmokeReport();
  const mainnet = put("m.report.json", JSON.stringify(report));
  const noTrust = (() => {
    const c = JSON.parse(readFileSync(join(LOCAL_DIR, "s3-signed.chain.json"), "utf8")) as Record<string, unknown>;
    delete c.trustedAnchor;
    return put("no-trust.chain.json", JSON.stringify(c));
  })();
  // a mutant may print nothing (a refusal): read that as an empty trust block, so the assertion says what is wrong instead of crashing
  const j = (s: string) => {
    try {
      return JSON.parse(s) as { trust: { pinned: boolean; simulated: boolean; localChain: boolean; source: string | null } };
    } catch {
      return { trust: { pinned: false, simulated: false, localChain: false, source: null } };
    }
  };

  // a recorded-file pass: never exit 0, never a bare VALID, always simulated
  const fx = await cli(b, [...fxArgs("s3-signed"), "--json"]);
  want(fx.code === 3, `local fixture: exit ${fx.code}, expected 3`);
  want(j(fx.out).trust.simulated === true && j(fx.out).trust.pinned === false, "local fixture: JSON must say simulated and not pinned");
  const fxH = await cli(b, fxArgs("s3-signed"));
  want(lastLine(fxH.out) === "VALID (SIMULATED: local fixture, registry named by the chain file)", `local fixture: last line is ${JSON.stringify(lastLine(fxH.out))}`);
  const fxA = await cli(b, [...fxArgs("s3-signed"), "--anchor", TEST_VERIFIER]);
  want(fxA.code === 3 && lastLine(fxA.out) === "VALID (SIMULATED: local fixture, registry supplied by you)", `local fixture with --anchor: exit ${fxA.code}, last line ${JSON.stringify(lastLine(fxA.out))}`);
  const fxN = await cli(b, [fxArgs("s3-signed")[0] as string, "--fixture", noTrust, "--anchor", TEST_VERIFIER]);
  want(fxN.code === 3, `local fixture, chain file naming no registry, --anchor: exit ${fxN.code}, expected 3`);
  // two registries for one recorded run must agree (in a pinned build a different --anchor is refused earlier, below)
  if (!pinned) {
    const conflict = await cli(b, [...fxArgs("s3-signed"), "--anchor", OTHER_VERIFIER]);
    want(conflict.code === 2 && /^UNDETERMINED/.test(lastLine(conflict.out)), `local fixture, --anchor differing from the chain file's: exit ${conflict.code}, last line ${JSON.stringify(lastLine(conflict.out))}`);
  }
  // a failed check is still 1
  want((await cli(b, fxArgs("s6-tampered-amount"))).code === 1, "an invalid report must still exit 1");

  if (!pinned) {
    const r = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, "--json"], mainnetReader(report));
    want(r.code === 3, `live pass against a supplied registry: exit ${r.code}, expected 3`);
    want(j(r.out).trust.pinned === false && j(r.out).trust.simulated === false && j(r.out).trust.source === "user-supplied", "live pass against a supplied registry: JSON must say supplied, not pinned, not simulated");
    const h = await cli(b, [mainnet, "--anchor", TEST_VERIFIER], mainnetReader(report));
    want(lastLine(h.out) === "VALID (registry supplied by you, not pinned)", `live pass against a supplied registry: last line ${JSON.stringify(lastLine(h.out))}`);
    const none = await cli(b, [mainnet]);
    want(none.code === 2 && none.built === 0, `no pinned registry and no --anchor: exit ${none.code}, built ${none.built}; expected 2 and nothing built`);
    // a rehearsal on a node on this machine says so; any other RPC leaves the line alone
    const loc = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, "--rpc", "http://127.0.0.1:8545", "--json"], mainnetReader(report));
    want(loc.code === 3 && j(loc.out).trust.localChain === true, `supplied registry on a loopback RPC: exit ${loc.code}, localChain ${j(loc.out).trust.localChain}; expected 3 and true`);
    const locH = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, "--rpc", "http://localhost:8545"], mainnetReader(report));
    want(lastLine(locH.out) === "VALID (registry supplied by you, not pinned; local chain)", `supplied registry on a loopback RPC: last line ${JSON.stringify(lastLine(locH.out))}`);
    for (const rpcs of [["https://my.rpc.example"], ["http://127.0.0.1.evil.example"]]) {
      const far = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u]), "--json"], mainnetReader(report));
      want(far.code === 3 && j(far.out).trust.localChain === false, `supplied registry on ${rpcs.join(" + ")}: localChain ${j(far.out).trust.localChain}; expected false`);
      const farH = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u])], mainnetReader(report));
      want(lastLine(farH.out) === "VALID (registry supplied by you, not pinned)", `supplied registry on ${rpcs.join(" + ")}: last line ${JSON.stringify(lastLine(farH.out))}`);
    }
    // a list that mixes a node on this machine with a remote one is neither a rehearsal nor a live check
    for (const rpcs of [["http://127.0.0.1:8545", "https://my.rpc.example"], ["https://my.rpc.example", "http://localhost:8545"]]) {
      const mixed = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u])], mainnetReader(report));
      want(mixed.code === 2 && mixed.built === 0 && mixed.out === "" && /--rpc mixes a node on this machine with a remote one/.test(mixed.err), `mixed RPC list ${rpcs.join(" + ")}: exit ${mixed.code}, built ${mixed.built}; expected a refusal (2)`);
    }
  } else {
    const r = await cli(b, [mainnet, "--json"], mainnetReader(report));
    want(r.code === 0, `live pass against the pinned registry: exit ${r.code}, expected 0`);
    want(j(r.out).trust.pinned === true && j(r.out).trust.simulated === false && j(r.out).trust.source === "pinned", "live pass against the pinned registry: JSON must say pinned, not simulated");
    const h = await cli(b, [mainnet], mainnetReader(report));
    want(lastLine(h.out) === "VALID", `live pass against the pinned registry: last line ${JSON.stringify(lastLine(h.out))}`);
    const same = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, "--json"], mainnetReader(report));
    want(same.code === 0 && j(same.out).trust.source === "pinned", `--anchor naming the pinned address: exit ${same.code}, source ${j(same.out).trust.source}; expected 0 and pinned`);
    // a local node can fake the pinned address: whatever the registry, a run read from a node on this machine is never exit 0
    const pl = await cli(b, [mainnet, "--rpc", "http://127.0.0.1:8545", "--json"], mainnetReader(report));
    want(pl.code === 3, `pinned registry on a loopback RPC: exit ${pl.code}, expected 3`);
    want(j(pl.out).trust.source === "pinned" && j(pl.out).trust.pinned === false && j(pl.out).trust.localChain === true, "pinned registry on a loopback RPC: JSON must say source pinned, pinned false, localChain true");
    const plH = await cli(b, [mainnet, "--rpc", "http://localhost:8545"], mainnetReader(report));
    want(lastLine(plH.out) === "VALID (pinned registry, but read from a local chain, not QIE mainnet)", `pinned registry on a loopback RPC: last line ${JSON.stringify(lastLine(plH.out))}`);
    const plA = await cli(b, [mainnet, "--anchor", TEST_VERIFIER, "--rpc", "http://[::1]:8545", "--json"], mainnetReader(report));
    want(plA.code === 3 && j(plA.out).trust.pinned === false, `--anchor equal to the pin on a loopback RPC: exit ${plA.code}, pinned ${j(plA.out).trust.pinned}; expected 3 and false`);
    // the only exit-0 path: the pinned registry read from remote RPCs (QIE's defaults, or ones you name), none of them on this machine
    const remote = await cli(b, [mainnet, "--rpc", "https://my.rpc.example", "--json"], mainnetReader(report));
    want(remote.code === 0 && j(remote.out).trust.pinned === true && j(remote.out).trust.localChain === false, `pinned registry on a remote RPC: exit ${remote.code}, localChain ${j(remote.out).trust.localChain}; expected 0 and false`);
    // a mixed list is neither: refused, nothing built
    for (const rpcs of [["http://127.0.0.1:8545", "https://evm-rpc.qie.digital"], ["https://evm-rpc.qie.digital", "http://localhost:8545"]]) {
      const mixed = await cli(b, [mainnet, ...rpcs.flatMap((u) => ["--rpc", u])], mainnetReader(report));
      want(mixed.code === 2 && mixed.built === 0 && mixed.out === "" && /--rpc mixes a node on this machine with a remote one/.test(mixed.err), `pinned build, mixed RPC list ${rpcs.join(" + ")}: exit ${mixed.code}, built ${mixed.built}; expected a refusal (2)`);
    }
    // the pin cannot be replaced by a flag
    const over = await cli(b, [mainnet, "--anchor", OTHER_VERIFIER, "--json"], mainnetReader(report));
    want(over.code === 2 && over.out === "" && over.built === 0, `--anchor differing from the pin: exit ${over.code}, stdout ${JSON.stringify(over.out.slice(0, 40))}, readers built ${over.built}; expected a refusal (2) before anything is built`);
    want(/is not the registry pinned in this build/.test(over.err), `--anchor differing from the pin: message ${JSON.stringify(over.err)}`);
    // ... except for a rehearsal on a node on this machine, which deploys a registry of its own: exit 3, never 0
    const other = mainnetSmokeReport(OTHER_VERIFIER);
    const otherFile = put("other.report.json", JSON.stringify(other));
    const lo = await cli(b, [otherFile, "--anchor", OTHER_VERIFIER, "--rpc", "http://127.0.0.1:8545", "--json"], mainnetReader(other));
    want(lo.code === 3, `--anchor differing from the pin on a loopback RPC: exit ${lo.code}, expected 3`);
    want(j(lo.out).trust.pinned === false && j(lo.out).trust.localChain === true && j(lo.out).trust.source === "user-supplied", "--anchor differing from the pin on a loopback RPC: JSON must say supplied, not pinned, local chain");
    const loH = await cli(b, [otherFile, "--anchor", OTHER_VERIFIER, "--rpc", "http://[::1]:8545"], mainnetReader(other));
    want(lastLine(loH.out) === "VALID (registry supplied by you, not pinned; local chain)", `--anchor differing from the pin on a loopback RPC: last line ${JSON.stringify(lastLine(loH.out))}`);
    // anything that is not wholly on this machine is still refused, before a reader is built
    for (const rpcs of [[], ["https://evm-rpc.qie.digital"], ["http://127.0.0.1:8545", "https://evm-rpc.qie.digital"], ["http://127.0.0.1.evil.example"], ["http://localhost.evil.example"], ["http://127.0.0.1@evil.example"], ["http://0.0.0.0:8545"], ["http://[::ffff:127.0.0.1]:8545"]]) {
      const bad = await cli(b, [otherFile, "--anchor", OTHER_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u])], mainnetReader(other));
      want(bad.code === 2 && bad.built === 0 && bad.out === "", `--anchor differing from the pin, RPC ${rpcs.join(" + ") || "(none)"}: exit ${bad.code}, built ${bad.built}; expected a refusal (2)`);
    }
    // a wrong registry on a loopback chain is still INVALID (the e2e's --anchor 0x..ee case)
    const wrong = await cli(b, [mainnet, "--anchor", "0x00000000000000000000000000000000000000ee", "--rpc", "http://127.0.0.1:8545"], mainnetReader(report));
    want(wrong.code === 1 && /wrong_verifier/.test(wrong.out), `wrong registry on a loopback RPC: exit ${wrong.code}; expected 1 with wrong_verifier`);
    const overFx = await cli(b, [...fxArgs("s3-signed"), "--anchor", OTHER_VERIFIER]);
    want(overFx.code === 2 && /is not the registry pinned in this build/.test(overFx.err), `--anchor differing from the pin, local fixture: exit ${overFx.code}, expected a refusal (2)`);
  }

  // the loopback rule itself (the treasury CLI's rule)
  for (const u of ["http://127.0.0.1:8545", "http://localhost:8545/", "http://[::1]:8545", "HTTP://LOCALHOST:1", "https://127.0.0.1", "http://127.1:8545"]) want(b.isLoopbackUrl(u) === true, `isLoopbackUrl: ${u} is on this machine`);
  for (const u of ["https://evm-rpc.qie.digital", "http://127.0.0.1.evil.example", "http://localhost.evil.example", "http://127.0.0.1@evil.example", "http://evil.example#@127.0.0.1", "http://0.0.0.0:8545", "http://192.168.1.10:8545", "http://[::ffff:127.0.0.1]:8545", "ftp://127.0.0.1", "ws://127.0.0.1:8546", "file:///etc/hosts", "127.0.0.1:8545", "nonsense", ""]) want(b.isLoopbackUrl(u) === false, `isLoopbackUrl: ${JSON.stringify(u)} is not on this machine`);

  // the "is this pass pinned" rule, on hand-built results: only the full combination is pinned
  const base = { mode: "mainnet", trust: { pinned: true, simulated: false, source: "pinned" } };
  want(b.isPinnedResult(base) === true, "isPinnedResult: a live, pinned, non-simulated result must be pinned");
  want(b.isPinnedResult({ ...base, mode: "local-fixture" }) === false, "isPinnedResult: a local-fixture result is never pinned");
  want(b.isPinnedResult({ ...base, mode: null }) === true, "isPinnedResult: only a local-fixture mode is excluded by mode (the trust block decides the rest)");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, simulated: true } }) === false, "isPinnedResult: simulated is never pinned");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, pinned: false } }) === false, "isPinnedResult: pinned false is not pinned");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, localChain: true } }) === false, "isPinnedResult: a result read from a local chain is never pinned");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, localChain: false } }) === true, "isPinnedResult: localChain false does not weaken a pinned result");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, pinned: "true" } }) === false, "isPinnedResult: a truthy non-boolean is not pinned");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, source: "user-supplied" } }) === false, "isPinnedResult: a supplied registry is not pinned");
  want(b.isPinnedResult({ ...base, trust: { ...base.trust, source: null } }) === false, "isPinnedResult: no source is not pinned");
  want(b.isPinnedResult({ ...base, trust: { pinned: true, source: "pinned" } }) === true, "isPinnedResult: a missing simulated flag is not a claim of simulation");
  return problems;
}

const MUTATIONS: Mutation[] = [
  // the exit code
  { name: "every valid run exits 0", file: "cli-main", from: "(isPinnedResult(result) ? EXIT.valid : EXIT.validNotPinned)", to: "EXIT.valid" },
  { name: "every valid run exits 3 (even a pinned live one)", file: "cli-main", from: "(isPinnedResult(result) ? EXIT.valid : EXIT.validNotPinned)", to: "EXIT.validNotPinned" },
  { name: "the not-pinned exit code is 1", file: "cli-main", from: "validNotPinned: 3", to: "validNotPinned: 1" },
  { name: "the not-pinned exit code is 2", file: "cli-main", from: "validNotPinned: 3", to: "validNotPinned: 2" },
  // the pin refusal (`REPORT_ANCHOR ?? args.anchor` is a second line of defence behind it: once the refusal holds, the two orders pick the same address, so swapping them is an equivalent mutant and is not listed)
  { name: "--anchor replaces the pin without a word", file: "cli-main", from: "args.anchor !== REPORT_ANCHOR.toLowerCase() && !localChain) {", to: "false) {" },
  { name: "the pin is only protected against a mainnet report", file: "cli-main", from: "args.anchor !== REPORT_ANCHOR.toLowerCase() && !localChain) {", to: "args.anchor !== REPORT_ANCHOR.toLowerCase() && !localChain && !args.fixture) {" },
  { name: "the pinned address itself is refused as --anchor", file: "cli-main", from: "args.anchor !== REPORT_ANCHOR.toLowerCase() && !localChain) {", to: "true && !localChain) {" },
  { name: "the loopback exception is removed (a rehearsal cannot name its own registry)", file: "cli-main", from: "args.anchor !== REPORT_ANCHOR.toLowerCase() && !localChain) {", to: "args.anchor !== REPORT_ANCHOR.toLowerCase()) {" },
  { name: "the loopback exception also applies with no --rpc (the default QIE endpoints are not local)", file: "cli-main", from: "const localChain = args.rpc.length > 0 && args.rpc.every(isLoopbackUrl);", to: "const localChain = args.rpc.every(isLoopbackUrl);" },
  { name: "the loopback exception applies when only some RPCs are local", file: "cli-main", from: "const localChain = args.rpc.length > 0 && args.rpc.every(isLoopbackUrl);", to: "const localChain = args.rpc.some(isLoopbackUrl);" },
  { name: "the loopback exception applies to any RPC", file: "cli-main", from: "const localChain = args.rpc.length > 0 && args.rpc.every(isLoopbackUrl);", to: "const localChain = args.rpc.length > 0;" },
  { name: "the loopback exception is never taken for the label", file: "cli-main", from: "...(mode === \"mainnet\" && localChain ? { localChain } : {})", to: "" },
  { name: "the override is refused even on a loopback chain: --anchor loses to the pin", file: "cli-main", from: "const anchor = args.anchor ?? REPORT_ANCHOR;", to: "const anchor = REPORT_ANCHOR ?? args.anchor;" },
  { name: "the trust source is always user-supplied", file: "cli-main", from: 'trustSource = REPORT_ANCHOR !== null && anchor.toLowerCase() === REPORT_ANCHOR.toLowerCase() ? "pinned" : "user-supplied";', to: 'trustSource = "user-supplied";' },
  { name: "the trust source is always pinned", file: "cli-main", from: 'trustSource = REPORT_ANCHOR !== null && anchor.toLowerCase() === REPORT_ANCHOR.toLowerCase() ? "pinned" : "user-supplied";', to: 'trustSource = "pinned";' },
  { name: "the trust source is pinned whenever something is pinned (a loopback override would claim the pin)", file: "cli-main", from: 'trustSource = REPORT_ANCHOR !== null && anchor.toLowerCase() === REPORT_ANCHOR.toLowerCase() ? "pinned" : "user-supplied";', to: 'trustSource = REPORT_ANCHOR !== null ? "pinned" : "user-supplied";' },
  // what counts as a node on this machine
  { name: "any host containing localhost is local", file: "cli-main", from: 'host === "localhost" || host === "127.0.0.1" || host === "[::1]"', to: 'host.includes("localhost") || host === "127.0.0.1" || host === "[::1]"' },
  { name: "any host containing 127.0.0.1 is local", file: "cli-main", from: 'host === "localhost" || host === "127.0.0.1" || host === "[::1]"', to: 'host === "localhost" || host.includes("127.0.0.1") || host === "[::1]"' },
  { name: "0.0.0.0 is local", file: "cli-main", from: 'host === "localhost" || host === "127.0.0.1" || host === "[::1]"', to: 'host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "0.0.0.0"' },
  { name: "the IPv6 loopback is not local", file: "cli-main", from: 'host === "localhost" || host === "127.0.0.1" || host === "[::1]"', to: 'host === "localhost" || host === "127.0.0.1"' },
  { name: "the scheme is not checked", file: "cli-main", from: 'if (url.protocol !== "http:" && url.protocol !== "https:") return false;', to: "" },
  { name: "an unparseable URL is local", file: "cli-main", from: "} catch {\n    return false;\n  }\n  if (url.protocol", to: "} catch {\n    return true;\n  }\n  if (url.protocol" },
  { name: "the host is read from the raw text, not the parsed URL", file: "cli-main", from: "const host = url.hostname.toLowerCase();", to: "const host = u.replace(/^[a-z]+:\\/\\//i, \"\").split(/[:/]/)[0]!.toLowerCase();" },
  // the last line
  { name: "a bare VALID for every pass", file: "render", from: 'if (isPinnedResult(r)) return "";', to: 'return "";' },
  { name: "a simulated pass says nothing about being simulated", file: "render", from: 'return ` (SIMULATED: local fixture, registry ${registry})`;', to: 'return "";' },
  { name: "the local-chain label is never printed", file: "render", from: 'const local = isLocal ? "; local chain" : "";', to: 'const local = "";' },
  { name: "the local-chain label is always printed", file: "render", from: 'const local = isLocal ? "; local chain" : "";', to: 'const local = "; local chain";' },
  { name: "a pinned registry read from a local chain gets no wording of its own", file: "render", from: 'if (src === "pinned" && isLocal) return " (pinned registry, but read from a local chain, not QIE mainnet)";', to: "" },
  { name: "a local chain is not recognised in the last line", file: "render", from: "const isLocal = r.trust?.localChain === true;", to: "const isLocal = false;" },
  { name: "a supplied registry is not named on the last line", file: "render", from: 'if (src === "user-supplied") return ` (registry supplied by you, not pinned${local})`;', to: 'if (src === "user-supplied") return "";' },
  { name: "a recorded run is not recognised by its mode", file: "render", from: 'if (r.mode === "local-fixture" || r.trust?.simulated === true) {', to: "if (false) {" },
  { name: "a simulated pass names the wrong registry origin", file: "render", from: '"the address pinned in this build" : "named by the chain file"', to: '"the address pinned in this build" : "supplied by you"' },
  // a local node can fake the pinned address: never exit 0
  { name: "a result read from a local chain can be pinned (the flag)", file: "verify", from: 'pinned: source === "pinned" && !simulated && !localChain, simulated, localChain }', to: 'pinned: source === "pinned" && !simulated, simulated, localChain }' },
  { name: "a result read from a local chain can be pinned (the rule)", file: "verify", from: "r.trust.localChain !== true && ", to: "" },
  { name: "a mixed RPC list is accepted", file: "cli-main", from: "if (args.rpc.some(isLoopbackUrl) && !localChain) {", to: "if (false) {" },
  { name: "an all-loopback RPC list is refused as mixed", file: "cli-main", from: "if (args.rpc.some(isLoopbackUrl) && !localChain) {", to: "if (args.rpc.some(isLoopbackUrl)) {" },
  // the rule: is this pass pinned
  { name: "a local-fixture result can be pinned", file: "verify", from: 'r.mode !== "local-fixture" && ', to: "" },
  { name: "a simulated result can be pinned", file: "verify", from: "r.trust.simulated !== true && ", to: "" },
  { name: "pinned is not required", file: "verify", from: "r.trust.pinned === true && ", to: "" },
  { name: "the source is not required to be pinned", file: "verify", from: ' && r.trust.source === "pinned"', to: "" },
  { name: "pinned is truthy rather than true", file: "verify", from: "r.trust.pinned === true &&", to: "!!r.trust.pinned &&" },
];

describe("what a VALID rests on: mutation check", () => {
  const all = async (m: Mutation | null) => [...(await basisProblems(await load(m, false), false)), ...(await basisProblems(await load(m, true), true))];

  it("the unmutated bundles (nothing pinned, and the testkit registry pinned) pass every assertion", async () => {
    expect(await all(null)).toEqual([]);
  }, 120_000);

  it.each(MUTATIONS.map((m) => [m.name, m] as const))("is killed: %s", async (_name, m) => {
    expect((await all(m)).length, `mutation "${m.name}" survived`).toBeGreaterThan(0);
  }, 120_000);
});
