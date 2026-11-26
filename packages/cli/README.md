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
| `init --owner A --payer A... --signer A... [--verifier A] [--salt H] [--mode mainnet\|local-fixture]` | create `./remitweft.ledger.json`; prints the ledger id. `--verifier` defaults to the ReportAnchor pinned in `@remitweft/core` once there is one; until then it is required |
| `payer bind [--payer A]` / `payer status` | prints the `cast send <ReportAnchor> "bindPayer(bytes32)" <ledgerId>` each payer wallet must send itself (permanent, one wallet = one ledger); reads whether each payer is bound to this ledger, to another, or not at all |
| `import <pain001.xml> --source sample\|uploaded` | idempotent import; prints added / ignored / conflicts and parser warnings |
| `pay <endToEndId> \| --invoice-key 0x… [--amount Q] [--plain]` | prints the 88-byte (reference) or 68-byte (plain) calldata and the `cast send` line |
| `event add <txHash>[:<logIndex>] [--rpc URL...]` | reads the transfer from chain (2 confirmations, QUSDC, chain 1990), records it |
| `status [--rpc URL...] [--offline]` | invoices, transfers, totals, issues; unresolved reads "5.00 received, 5.00 still owed, allocation unresolved"; warns loudly when a payer is not bound to this ledger (`--offline` skips that chain read) and shows a displaced signature with the command that withdraws it |
| `allocate request (--invoice I \| --invoice-key 0x…) --event T:N --amount Q [--out req.json]` | pre-checks with the engine, writes the EIP-712 typed data, prints the sign command |
| `allocate add --request req.json --signature 0x... [--signer A]` | records a SIGNER allocation, or prints the plain rejection code |
| `allocate remove (--invoice I \| --invoice-key 0x…) --event T[:N]` | withdraws a signed allocation from the draft: one the payment's own reference displaced (`reference_displaced`) or one that simply does not fit (`over_cap`); chain references cannot be removed |
| `report build [--out report.json] [--rpc URL...] [--seq N --prev H] [--allow-unbound]` | refuses unless every payer is bound to this ledger (`payer_not_bound`) and the ledger has no displaced signature; reads `latestSeq` from the ReportAnchor, writes the report, prints its hash and the `anchor` command |

Every command takes `--ledger-file <path>`, `--json` and `--help`. Printed `cast` lines use
`--account <keystore>` by default; give `--account NAME`, or `--cast-signer="<cast flags>"` for anything
else, and `--legacy` if the node needs legacy transactions. Amounts are decimal QUSDC strings (6 decimals)
converted with string math, never floats.

Walk-through on a local node with no funds: `scripts/rehearsal/run.sh`. The real run: `docs/RUNBOOK-mainnet.md`.

## Printed commands are shell-safe

Every `cast ...`, `remitweft ...` and `pnpm verify ...` line this tool prints is meant to be pasted into a shell, and invoice ids, supplier names and file paths come from files you imported or typed. A pain.001 id may legitimately contain `;` `$` backticks quotes `&` `|` and spaces, so no printed command ever interpolates one:

- hints name an invoice by its **invoice key** (`0x` + 64 hex digits, shown by `status --json`), never by its free-text id; the human id appears only as display text beside the command, with control characters and backticks shown as `\uXXXX`;
- values the CLI computed (addresses, hashes, calldata, sequence numbers, log indexes) are checked for their exact shape at the point the command is built, and the build fails loudly if one is not;
- paths and `--rpc` URLs go through one POSIX single-quote escaper (`src/shell.ts`); a path that starts with `-` is printed as `./-...`; an `--rpc` that is not an `http(s)://` URL is refused; a path with a control character is refused;
- everything written to a terminal has control, bidi and zero-width characters shown as escapes.

`test/shell-injection.test.ts` runs every printed line through a real `sh -c` with `remitweft`, `cast` and `pnpm` stubbed, for ids such as `INV-1'; touch /tmp/pwned; echo '`, `$(touch x)`, backticks, a leading `--` and a newline, and checks that exactly one command ran, no file was created, and each path or URL arrived as one literal argument. It also fails when the quoting is weakened (mutation check).

`--cast-signer "<flags>"` is printed verbatim: it is your own text (it may need `$VAR` expansion), and it must be a single line.

Not in v1: due dates. The engine's `Instruction` carries no due date, so `status` shows the amount due, not when it is due.
