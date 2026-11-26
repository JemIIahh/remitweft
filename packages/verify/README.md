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

**Exit codes:** `0` VALID, `1` INVALID (a check failed), `2` UNDETERMINED (something could not be checked, e.g. the RPC is unreachable: nothing may be concluded) or usage / unreadable file.

**The exit code is the machine-readable truth.** The last line printed is always the verdict (`VALID`, `INVALID — …` or `UNDETERMINED — …`), built only from constants of this program, never from report or RPC text. Scripts and CI should read the exit code, not parse text.

## Which registry is believed

The `verifier` address inside a report is attacker-controlled input: anyone can deploy a contract that answers `anchorOf(ledgerId, seq)` with the hash of a forged report (even a byte-identical copy of ReportAnchor whose constructor pre-wrote the storage). So a mainnet report is checked **only** against the registry the verifier trusts, never against the address the report names:

- the `ReportAnchor` address pinned in this build (`REPORT_ANCHOR`, docs/SPEC.md section 1), or the one you name with `--anchor <address>`;
- if the report's `verifier` is any other address, the `ledger` check fails with `wrong_verifier` and **nothing is read from either address**: no anchor, no payer binding;
- while no address is pinned, a mainnet report without `--anchor` exits 2 with exactly: `This build pins no ReportAnchor address yet. Pass --anchor <address> to name the registry you trust.`;
- the output always says where the trusted address came from, in one of three words: *pinned in this build*, *configured by whoever deployed this copy of the verifier (not pinned in the code)*, or *supplied by the person running this verifier (not pinned)*. `--anchor` is always the last one. "Pinned" is only ever used for the address compiled into the build: a library caller that claims `trustSource: "pinned"` for any other address gets a `TrustSourceError` (never a verdict);
- a `mode: "local-fixture"` report is checked only against a recorded chain file (`--fixture`; a live reader is refused with UNDETERMINED and nothing is read, because the mode is read from the report and must not decide how much to trust). The registry it believes is the one the chain file names as trusted (`trustedAnchor` in the file, a SIMULATED contract, said so in the banner), or the one you name with `--anchor`. A chain file that names none, with no `--anchor`, is UNDETERMINED ("this chain file names no trusted registry"). The address in the report is never a source of trust, in any mode;
- a mainnet report is never checked against a recorded file: the CLI refuses `--fixture` for it, and the library throws `ReaderNotLiveError` (never a verdict) if a mainnet report is given a reader whose `kind` is not `"live"`. A live reader's own `trustedAnchor` is ignored: a live chain never says whom to trust.

## Nine checks, all run, none skipped silently

1. **schema**: well-formed `remitweft.report/v1` (strict: unknown fields, hex case, canonical amounts, control/bidi/invisible characters in text fields are all refused); the canonical hash is computed. The raw JSON text is read by a strict parser of our own: a repeated key anywhere, a `__proto__` or `constructor` key, a non-finite or inexact number are `malformed_report`, naming the path.
2. **ledger**: `ledger.id == keccak256(owner, salt)`, and the report's registry is the trusted one.
3. **payers** (CHAIN): every address in `ledger.payers` has bound itself to this ledger on the trusted registry (`ledgerOfPayer`), read at the pinned confirmed block on every reachable RPC. A wallet that is unbound, or bound to another ledger, is `payer_not_bound`: that is what stops a treasury from claiming someone else's payment, or one transfer from settling invoices in two ledgers.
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

`trustSource` (`"pinned" | "configured" | "user-supplied"`) says where `trustedAnchor` came from; the default is `"pinned"` for the build's pinned address and `"user-supplied"` for anything else, and the result carries it as `trust.source`. `trustedAnchor` is required for a `mode: "mainnet"` report (without it the result is UNDETERMINED and no registry is read). For a `mode: "local-fixture"` report it overrides `reader.trustedAnchor`, the registry the recorded chain file trusts; the reader must be a recorded one (`reader.kind === "fixture"`) or the result is UNDETERMINED with no read. `reader` is a `ChainReader` from `@remitweft/chain`; a mainnet report needs a live one (`reader.kind === "live"`), otherwise both functions throw `ReaderNotLiveError` before reading anything. A transfer that is not yet confirmed deeply enough (`not_enough_confirmations`) is a failure that says to try again in a minute.

## What this proves, and what it cannot

**Proves:** the disclosed ledger is internally consistent; the cited events are real QUSDC transfers on chain 1990; each signed allocation came from an authorized signer; the disclosed report is the one the owner anchored, on the registry this verifier trusts; every paying wallet bound itself to this ledger.

**Cannot prove:** that the treasury disclosed every invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was meant for a given invoice (that is exactly what the signature says); that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself).
