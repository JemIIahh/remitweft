# remitweft-verify

Checks a RemitWeft reconciliation report against QIE mainnet (chain 1990). Read-only: no wallet, no key, no gas. Node 22+. Library (browser or Node, workspace only): `verifyReport(json, { reader })` from `src/verify.ts`.

```sh
npx remitweft-verify report.json                        # mainnet report: live QIE RPC, both pinned endpoints cross-checked
npx remitweft-verify report.json --rpc https://my.rpc   # your own endpoint(s) instead (repeatable)
npx remitweft-verify report.json --json                 # full result as JSON
npx remitweft-verify demo.report.json --fixture demo.chain.json   # local-fixture reports only (prints a banner)
pnpm verify fixtures/local/s3-signed.report.json --fixture fixtures/local/s3-signed.chain.json   # in the repo
```

**Exit codes:** `0` VALID, `1` INVALID (a check failed), `2` UNDETERMINED (e.g. RPC unreachable: nothing could be concluded) or usage / unreadable file.

**Eight checks**, all run, none skipped silently: report format, ledger id, every transfer re-read from QIE by tx hash, chain references recomputed, EIP-712 signatures, accounting rules, the on-chain anchor of the report hash, invoice statuses (CHAIN / SIGNER / IMPORTED).

**Proves:** the disclosed ledger is internally consistent; the cited events are real QUSDC transfers on chain 1990; each signed allocation came from an authorized signer; the disclosed report is the one the owner anchored at the contract the report names.

**Cannot prove:** that the treasury disclosed every invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was meant for a given invoice (that is exactly what the signature says); that the contract the report names is the official ReportAnchor (check the address it prints).
