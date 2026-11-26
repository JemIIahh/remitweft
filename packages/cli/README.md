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
| `init --owner A --payer A... --signer A... [--verifier A] [--salt H] [--mode mainnet\|local-fixture] [--local-fixture]` | create `./remitweft.ledger.json`; prints the ledger id. `--verifier` defaults to the ReportAnchor pinned in `@remitweft/core` once there is one; until then it is required |
| `payer bind [--payer A]` / `payer status` | prints the `cast send <ReportAnchor> "bindPayer(bytes32)" <ledgerId>` each payer wallet must send itself (permanent, one wallet = one ledger); reads whether each payer is bound to this ledger, to another, or not at all |
| `import <pain001.xml> --source sample\|uploaded` | idempotent import; prints added / ignored / conflicts and parser warnings |
| `pay <endToEndId> \| --invoice-key 0x… [--amount Q] [--plain] [--payer A]` | prints the 88-byte (reference) or 68-byte (plain) calldata and the `cast send` line, which carries `--from <payer>`; a ledger with several payers needs `--payer` |
| `event add <txHash>[:<logIndex>] [--rpc URL...]` | reads the transfer from chain (2 confirmations, QUSDC, chain 1990), records it |
| `status [--rpc URL...] [--offline]` | invoices, transfers, totals, issues; unresolved reads "5.00 received, 5.00 still owed, allocation unresolved"; re-reads every recorded transfer from the chain and shows an invoice whose evidence the chain does not confirm as `unverified`, never `settled`; heads the output with the failures when the workspace fails the engine's rules; warns loudly when a payer is not bound to this ledger; shows a displaced signature with the command that withdraws it. `--offline` skips every chain read and says the transfers were NOT re-read |
| `allocate request (--invoice I \| --invoice-key 0x…) --event T:N --amount Q [--out req.json]` | pre-checks with the engine, writes the EIP-712 typed data, prints what it says in words with its **digest**, and prints the sign command with the typed data **inline** (`cast wallet sign --data '<json>'`), so what is signed is exactly what was printed |
| `allocate add --request req.json --digest 0x… --signature 0x... [--signer A]` | recomputes the request file's digest and refuses unless it equals the `--digest` that `request` printed (a file swapped in between is refused, `request_changed`); then records a SIGNER allocation, or prints the plain rejection code |
| `allocate remove (--invoice I \| --invoice-key 0x…) --event T[:N]` | withdraws a signed allocation from the draft: one the payment's own reference displaced (`reference_displaced`) or one that simply does not fit (`over_cap`); chain references cannot be removed |
| `report build [--out report.json] [--rpc URL...] [--seq N --prev H] [--allow-unbound]` | refuses unless the workspace passes the engine's rules, **every cited transfer has just been re-read from the chain and matches the workspace field by field** (`events_not_confirmed`), and every payer is bound to this ledger (`payer_not_bound`); reads `latestSeq` from the ReportAnchor, writes the report, prints its hash and the `anchor` command (`--from <ledger owner>`) |

Every command takes `--ledger-file <path>`, `--json` and `--help`. Printed `cast` lines use
`--account <keystore>` by default; give `--account NAME`, or `--cast-signer="<cast flags>"` for anything
else, and `--legacy` if the node needs legacy transactions. Amounts are decimal QUSDC strings (6 decimals)
converted with string math, never floats.

Walk-through on a local node with no funds: `scripts/rehearsal/run.sh`. The real run: `docs/RUNBOOK-mainnet.md`.

## The workspace is a cache, and a plain file: nothing is printed from one that fails its own rules

`remitweft.ledger.json` can be edited by anyone with write access, and reading it only proves its *shape*. So there is one load step (`src/guard.ts`) that every command printing something to be sent, signed or anchored goes through (`pay`, `payer bind`, `payer status`, `allocate request`, `report build`): it runs the engine's whole `checkReportRules` on the workspace (instruction hashes, signatures, references, caps, ledger id, and for a mainnet workspace the registry pinned in this build) and **refuses on any failure**, printing the codes and nothing else. `status` is the read-only view: it heads its output with the failures and never shows an invoice as settled when the workspace is unsound. `allocate remove` is never blocked, because it is how a signature that no longer fits is withdrawn.

Rules cannot tell a transfer that happened from one written into the file, so the chain is asked: `report build` re-reads **every** transfer the report would cite (`readTransferEvent`, by transaction hash, the same fields the verifier compares, including the calldata reference) before it writes a report or prints an anchor command, and `status` does the same unless `--offline`. A transfer the chain does not show, or shows differently, refuses the build and turns the invoices resting on it into `unverified`.

`payer status` and `status` also say, in one plain line, when a payer address holds contract code at the pinned block (the chain reader reads it with the binding): "is a contract wallet: its binding is only as strong as the contract's own call policy. A guarded multisig (such as Safe) is fine; an open relay can be bound by anyone." It is a note, never a refusal, and it changes no verdict or exit code.

A workspace whose verifier is not the `REPORT_ANCHOR` pinned in this build is refused (`wrong_verifier`) by **every** command that acts on it (`status` lists it among its failures instead); with nothing pinned yet, every command that targets the registry prints `(not pinned in this build ...)` next to its address.

## Rehearsal or real: the operator and the build decide, never the file

The workspace file records a `mode` (`mainnet` or `local-fixture`), but anyone who can edit the file can flip it, so the file's `mode` never switches a check off. Two things decide:

- **The build**: when `REPORT_ANCHOR` is pinned in `@remitweft/core`, every workspace must name it.
- **The operator**: only an explicit `--local-fixture` on **this invocation** skips the pin, because a rehearsal uses a contract of its own. It must agree with the mode `init` recorded (`init --local-fixture`, or `--mode local-fixture` together with the flag). A file that says `local-fixture` without the flag, or a mainnet ledger with the flag, is refused (`mode_not_allowed`) by every command, pinned or not. With the flag, every RPC in use must be on this machine (`http://127.0.0.1:<port>`, `localhost` or `[::1]`, and the default QIE RPCs count as in use when `--rpc` is left out), otherwise it is refused (`rpc_not_loopback`): a rehearsal workspace is never given a printed command for a real network.

Every command of a rehearsal begins its output with the `LOCAL FIXTURE MODE` banner (and `--json` documents carry `localFixture` and `banner`), and the commands it prints include `--local-fixture` so a pasted line is accepted as printed. A refusal prints nothing on stdout. With nothing pinned (today), a mainnet workspace still prints `(not pinned in this build ...)`, and the mode still cannot change silently, for the same reason.

**What the anchored report commits to.** `mode` and `verifier` are fields of the report, so they are inside the hash that `report build` prints and `anchor` writes to the chain: the anchored report commits to both. A report built from a rehearsal says `local-fixture`, and a verifier treats it as such (it prints the banner and never calls it mainnet evidence); a mainnet report names the registry it was anchored on, and the verifier checks that against the one registry it trusts.

## Printed `cast send` lines name their sender

Every printed `cast send` carries `--from <address>`: the paying wallet for `pay` and `payer bind`, the ledger owner for `anchor`. Cast checks it against the keystore, ledger or key behind the signer flags and **refuses to send when they are different accounts** (`Error: The specified sender via CLI/env vars does not match the sender configured via the hardware wallet's HD Path.`, exit code 1, nothing sent; the wording mentions a hardware wallet but it is the same check for `--account`, `--keystore` and `--private-key`). That is what stops the wrong keystore from making the *permanent* `bindPayer` for the wrong wallet. `cast wallet sign --from` does not check anything, so no `--from` is printed there; `allocate add` refuses a signature from anyone who is not an authorized signer of the ledger.

Invoice names are unambiguous handles: a name that fits more than one invoice (an EndToEndId, `MsgId/EndToEndId`, the label `status` shows, or an invoice key) is refused with the candidates and their invoice keys; `--invoice-key` always works. Files are written atomically with a random temp name, created exclusively (`O_EXCL`) with mode 0600, and never through a symbolic link.

## Printed commands are shell-safe

Every `cast ...`, `remitweft ...` and `pnpm verify ...` line this tool prints is meant to be pasted into a shell, and invoice ids, supplier names and file paths come from files you imported or typed. A pain.001 id may legitimately contain `;` `$` backticks quotes `&` `|` and spaces, so no printed command ever interpolates one:

- hints name an invoice by its **invoice key** (`0x` + 64 hex digits, shown by `status --json`), never by its free-text id; the human id appears only as display text beside the command, with control characters and backticks shown as `\uXXXX`;
- values the CLI computed (addresses, hashes, calldata, sequence numbers, log indexes) are checked for their exact shape at the point the command is built, and the build fails loudly if one is not;
- paths and `--rpc` URLs go through one POSIX single-quote escaper (`src/shell.ts`); a path that starts with `-` is printed as `./-...`; an `--rpc` that is not an `http(s)://` URL is refused; a path with a control character is refused;
- everything written to a terminal has control, bidi and zero-width characters shown as escapes.

`test/shell-injection.test.ts` runs every printed line through a real `sh -c` with `remitweft`, `cast` and `pnpm` stubbed, for ids such as `INV-1'; touch /tmp/pwned; echo '`, `$(touch x)`, backticks, a leading `--` and a newline, and checks that exactly one command ran, no file was created, and each path or URL arrived as one literal argument. It also fails when the quoting is weakened (mutation check).

`--cast-signer "<flags>"` is printed verbatim: it is your own text (it may need `$VAR` expansion), and it must be a single line.

Not in v1: due dates. The engine's `Instruction` carries no due date, so `status` shows the amount due, not when it is due.
