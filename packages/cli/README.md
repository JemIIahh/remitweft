# remitweft (CLI)

The treasury command line for RemitWeft. It keeps a ledger workspace (one JSON file holding a draft
`remitweft.report/v1`), imports `pain.001.001.09` instructions, reads QUSDC transfers from QIE by
transaction hash, records signed allocations, builds the report and prints the command that anchors it.

**It never sends a transaction and never holds a key.** Every command that spends funds or writes to a
chain is only *printed* as a `cast ...` line for you to run with your own signer (`--account <keystore>`
or `--ledger`). Signing an allocation is a printed `cast wallet sign` line too.

```sh
pnpm --filter remitweft build            # -> packages/cli/dist/remitweft.mjs (single file, Node 22+)
pnpm --filter remitweft dev -- --help    # run from source with vite-node
```

| Command | What it does |
|---|---|
| `init --owner A --payer A... --signer A... --verifier A [--salt H] [--mode mainnet\|local-fixture]` | create `./remitweft.ledger.json`; prints the ledger id |
| `import <pain001.xml> --source sample\|uploaded` | idempotent import; prints added / ignored / conflicts and parser warnings |
| `pay <endToEndId> [--amount Q] [--plain]` | prints the 88-byte (reference) or 68-byte (plain) calldata and the `cast send` line |
| `event add <txHash>[:<logIndex>] [--rpc URL...]` | reads the transfer from chain (2 confirmations, QUSDC, chain 1990), records it |
| `status` | invoices, transfers, totals, issues; unresolved reads "5.00 received, 5.00 still owed, allocation unresolved" |
| `allocate request --invoice I --event T:N --amount Q [--out req.json]` | pre-checks with the engine, writes the EIP-712 typed data, prints the sign command |
| `allocate add --request req.json --signature 0x... [--signer A]` | records a SIGNER allocation, or prints the plain rejection code |
| `report build [--out report.json] [--rpc URL...] [--seq N --prev H]` | reads `latestSeq` from the ReportAnchor, writes the report, prints its hash and the `anchor` command |

Every command takes `--ledger-file <path>`, `--json` and `--help`. Printed `cast` lines use
`--account <keystore>` by default; give `--account NAME`, or `--cast-signer="<cast flags>"` for anything
else, and `--legacy` if the node needs legacy transactions. Amounts are decimal QUSDC strings (6 decimals)
converted with string math, never floats.

Walk-through on a local node with no funds: `scripts/rehearsal/run.sh`. The real run: `docs/RUNBOOK-mainnet.md`.
