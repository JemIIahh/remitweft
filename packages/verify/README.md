# remitweft-verify

Checks a RemitWeft reconciliation report against QIE mainnet (chain 1990). Read-only: no wallet, no key, no gas. Node 22+.

```sh
npx remitweft-verify report.json                          # mainnet report: live QIE RPC (both pinned endpoints cross-checked), pinned registry
npx remitweft-verify report.json --anchor 0x…             # name the ReportAnchor registry you trust (see "Which registry is believed")
npx remitweft-verify report.json --rpc https://my.rpc     # your own RPC endpoint(s) instead (repeatable)
npx remitweft-verify report.json --json                   # the full result as JSON
npx remitweft-verify demo.report.json --fixture demo.chain.json   # local-fixture reports only (prints a banner)
pnpm verify fixtures/local/s3-signed.report.json --fixture fixtures/local/s3-signed.chain.json   # in the repo
```

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | VALID **against the registry pinned in this build, read from the live QIE chain**, and nothing weaker: none of the `--rpc` endpoints is a node on this machine |
| `3` | VALID, but only against a **simulated** registry (a `local-fixture` report read from a recorded chain file), a registry that is **supplied or configured, not pinned** (`--anchor`, or a library caller's own address), or **read from a node on this machine** (a local node can answer anything, the pinned address and chain id 1990 included) |
| `1` | INVALID (a check failed) |
| `2` | UNDETERMINED (something could not be checked, e.g. the RPC is unreachable: nothing may be concluded), or a usage error / unreadable file |

**The exit code is the machine-readable truth.** A script or CI step that must mean "this report is verified" tests for `0` and treats `3` as "not verified against a trusted registry": a pass that rests on an address someone handed you (a flag, a CI variable, a file from the party being verified) is exactly what `3` is for. The last line printed is always the verdict, built only from constants of this program, never from report or RPC text, and says the same in words:

| Last line | Exit | Rests on |
|---|---|---|
| `VALID` | 0 | the pinned registry, live chain |
| `VALID (SIMULATED: local fixture, registry named by the chain file)` | 3 | a recorded chain file and the simulated registry it names |
| `VALID (SIMULATED: local fixture, registry supplied by you)` | 3 | a recorded chain file and a registry you named with `--anchor` |
| `VALID (registry supplied by you, not pinned)` | 3 | the live chain, but the registry is the one you named with `--anchor` (while the build pins none, or on a local chain, see below) |
| `VALID (registry supplied by you, not pinned; local chain)` | 3 | the same, and every `--rpc` was a node on this machine (a rehearsal): not QIE mainnet either |
| `VALID (pinned registry, but read from a local chain, not QIE mainnet)` | 3 | the pinned registry, but every `--rpc` was a node on this machine, which can fake any address |
| `VALID (registry configured for this deployment, not pinned)` | 3 | the live chain, but the registry was configured by whoever deployed this copy (library callers) |
| `INVALID — n check(s) failed: …` | 1 | |
| `UNDETERMINED — … could not be completed (…)` | 2 | |

`--json` carries the same facts as `trust.pinned`, `trust.simulated` and `trust.localChain` (booleans) next to `trust.source` and `trust.basis`. `pinned: true` means exactly exit `0`; `simulated: true` means the run read a recorded file, and `localChain: true` that every RPC was a node on this machine, so in both cases the verdict says nothing about QIE mainnet. A `--rpc` list that mixes a node on this machine with a remote one is refused (exit 2): its result would be neither.

## Which registry is believed

The `verifier` address inside a report is attacker-controlled input: anyone can deploy a contract that answers `anchorOf(ledgerId, seq)` with the hash of a forged report (even a byte-identical copy of ReportAnchor whose constructor pre-wrote the storage). So a mainnet report is checked **only** against the registry the verifier trusts, never against the address the report names:

- the `ReportAnchor` address pinned in this build (`REPORT_ANCHOR`, docs/SPEC.md section 1), or, **only while the build pins none**, the one you name with `--anchor <address>`. Once a build pins an address, `--anchor` may only repeat it: a different address is refused with exit 2 before any file is read ("A build that pins a registry does not accept a different one"), because a pin that a flag can replace is no pin. The one exception is a rehearsal: when **every** `--rpc` is a node on this machine (`http://127.0.0.1:<port>`, `localhost` or `[::1]`, http or https; the same rule as the treasury CLI's `--local-fixture`, so `127.0.0.1.evil.example`, `127.0.0.1@evil.example`, `0.0.0.0` and `::ffff:127.0.0.1` do not count, and neither does giving no `--rpc`, since the default endpoints are QIE's), a different `--anchor` is accepted, because a local chain has a ReportAnchor of its own. That run is exit `3`, never `0`, and its last line ends `local chain`;
- if the report's `verifier` is any other address, the `ledger` check fails with `wrong_verifier` and **nothing is read from either address**: no anchor, no payer binding;
- while no address is pinned, a mainnet report without `--anchor` exits 2 with exactly: `This build pins no ReportAnchor address yet. Pass --anchor <address> to name the registry you trust.`;
- the output always says where the trusted address came from, in one of three words: *pinned in this build*, *configured by whoever deployed this copy of the verifier (not pinned in the code)*, or *supplied by the person running this verifier (not pinned)*. `--anchor` is always the last one. "Pinned" is only ever used for the address compiled into the build: a library caller that claims `trustSource: "pinned"` for any other address gets a `TrustSourceError` (never a verdict);
- a `mode: "local-fixture"` report is checked only against a recorded chain file (`--fixture`; a live reader is refused with UNDETERMINED and nothing is read, because the mode is read from the report and must not decide how much to trust). The registry it believes is the one the chain file names as trusted (`trustedAnchor` in the file, a SIMULATED contract, said so in the banner). If you also pass `--anchor`, the two must be **the same address**: a disagreement is UNDETERMINED (`trust_conflict`, "the registry you named is …, but this chain file says it trusts …") and nothing is read from either, because the chain file comes from the party being verified and neither address may silently win. A chain file that names none is UNDETERMINED ("this chain file names no trusted registry") unless you name one with `--anchor`. Every such pass is exit `3`, never `0`. The address in the report is never a source of trust, in any mode;
- a mainnet report is never checked against a recorded file: the CLI refuses `--fixture` for it, and the library throws `ReaderNotLiveError` (never a verdict) if a mainnet report is given a reader whose `kind` is not `"live"`. A live reader's own `trustedAnchor` is ignored: a live chain never says whom to trust.

## Nine checks, all run, none skipped silently

1. **schema**: well-formed `remitweft.report/v1` (strict: unknown fields, hex case, canonical amounts, control/bidi/invisible characters in text fields are all refused); the canonical hash is computed. The raw JSON text is read by a strict parser of our own: a repeated key anywhere, a `__proto__` or `constructor` key, a non-finite number, a negative zero, an integer beyond 2^53 and any number written with a fraction or an exponent (`1e-400`, `1990.00000000000001`, `1.0`: every number in a report is a plain integer, and such a spelling can round to an integer while another reader sees something else) are `malformed_report`, naming the path.
2. **ledger**: `ledger.id == keccak256(owner, salt)`, and the report's registry is the trusted one.
3. **payers** (CHAIN): every address in `ledger.payers` has bound itself to this ledger on the trusted registry (`ledgerOfPayer`), read at the pinned confirmed block on every reachable RPC. A wallet that is unbound, or bound to another ledger, is `payer_not_bound`: that is what stops a treasury from claiming someone else's payment, or one transfer from settling invoices in two ledgers. A bound wallet that is a **contract** (code at the pinned block, read by the chain reader as `payerHasCode`, cross-checked across RPCs) still passes, since a guarded multisig is a legitimate payer, but the check carries a plain note under its PASS line, `0x… is a contract: its binding is only as strong as the contract's own call policy (an open relay can be bound by anyone)`, because a binding is written by whoever calls `bindPayer` and a contract that relays arbitrary calls can be bound by anyone. `--json` lists those wallets as `contractPayers` (top level, lower-case addresses, empty when there are none) and the note as `notes` on the `payers` check. It never changes the verdict; a reader result that does not say whether the payer is a contract is not believed (UNDETERMINED).
4. **events** (CHAIN): every transfer re-read from QIE by transaction hash and compared field by field.
5. **references** (CHAIN): the chain-reference allocations recomputed from the verified transfers.
6. **signatures** (SIGNER): every EIP-712 signature recovers to an authorized signer and matches its disclosed invoice and transfer.
7. **accounting**: the ledger rules (caps, no double counting, counterparties, keys).
8. **anchor** (CHAIN): `anchorOf(ledger.id, seq)` on the trusted registry equals the report hash; `seq` 1 has no `prevReportHash`, `seq` > 1 has `prevReportHash == anchorOf(seq − 1)`; a newer anchor is reported as "superseded by seq N".
9. **result**: invoice statuses, shown only for a VALID report, each tagged CHAIN / SIGNER / IMPORTED.

Anything that cannot be checked (RPC down, readers disagreeing) is UNDETERMINED, never VALID.

## Terminal safety

A report is attacker-controlled input. Every piece of report or RPC text in human output passes through one sanitizer first: control characters (ESC, CR, BEL, backspace; a tab becomes a space), DEL and C1, line/paragraph separators, bidi controls, zero-width characters and BOM are shown as visible escapes such as `\u001b`, and a single field is cut at 200 characters. `--json` writes the same characters as `\uXXXX` escapes, so it parses back to the original value but never emits a raw control or bidi byte. Error messages on stderr go through the same sanitizer.

## Library

`src/verify.ts` is isomorphic (no Node APIs; the web app imports it):

```ts
verifyReportText(text, { reader, trustedAnchor, trustSource })   // parses the text strictly itself: use this when you hold the file's text
verifyReport(object, { reader, trustedAnchor })     // the CALLER is responsible for strict parsing: a duplicate key is already gone from a JSON.parse result
```

`trustSource` (`"pinned" | "configured" | "user-supplied"`) says where `trustedAnchor` came from; the default is `"pinned"` for the build's pinned address and `"user-supplied"` for anything else, and the result carries it as `trust.source`. `trustedAnchor` is required for a `mode: "mainnet"` report (without it the result is UNDETERMINED and no registry is read). For a `mode: "local-fixture"` report it must agree with `reader.trustedAnchor`, the registry the recorded chain file trusts (a disagreement is UNDETERMINED, `trust_conflict`; if the chain file names none, `trustedAnchor` is the registry); the result is marked `trust.simulated` and never `trust.pinned`; the reader must be a recorded one (`reader.kind === "fixture"`) or the result is UNDETERMINED with no read. `reader` is a `ChainReader` from `@remitweft/chain`; a mainnet report needs a live one (`reader.kind === "live"`), otherwise both functions throw `ReaderNotLiveError` before reading anything. `localChain: true` tells the verifier that every chain read goes to a node on this machine (the CLI sets it when every `--rpc` is loopback): the result is then never `pinned`, whatever the registry. Only `true` counts. A transfer that is not yet confirmed deeply enough (`not_enough_confirmations`) is a failure that says to try again in a minute.

## What this proves, and what it cannot

**Proves:** the disclosed ledger is internally consistent; the cited events are real QUSDC transfers on chain 1990; each signed allocation came from an authorized signer; the disclosed report is the one the owner anchored, on the registry this verifier trusts; every paying wallet bound itself to this ledger.

**Cannot prove:** that the treasury disclosed every invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was meant for a given invoice (that is exactly what the signature says); that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself).
