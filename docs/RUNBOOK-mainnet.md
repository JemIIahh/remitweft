# Runbook: the real RemitWeft run on QIE mainnet

This is the owner's step-by-step for the real end-to-end run (docs/EVIDENCE.md §4). It mirrors
`scripts/rehearsal/run.sh` step for step; the only differences are the network, the signer
(`--account <keystore>` instead of anvil's public test key) and the QUSDC (real, not a mock).

- Network: QIE mainnet, chain id **1990**. RPC `https://rpc1mainnet.qie.digital` (the CLI also uses `https://evm-rpc.qie.digital` to cross-check). Explorer `https://mainnet.qie.digital`.
- QUSDC: `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` (6 decimals).
- RemitWeft **never sends a transaction and never touches a key**. It prints `cast` lines; you run them with your own keystore. Every step below that spends funds is tagged **[SPENDS FUNDS]**; steps that only read are **[READ ONLY]**; signing a request is **[SIGN ONLY, free]**.
- The imported invoices are labeled `sample` (they come from `fixtures/sample/*.xml`). Never describe them as processed by the QIE ISO 20022 gateway: they were not.

## Do the rehearsal first (zero funds, 2 minutes)

```sh
TRANSCRIPT=scripts/rehearsal/LAST_RUN.txt scripts/rehearsal/run.sh
```

It picks a free local port itself (8545 if nothing is there; `REHEARSAL_PORT=N` insists on one), starts its own anvil and proves that node is its own before sending anything. It ends with `REHEARSAL PASS`. It includes the payer binding (step 5 below) and a negative act, on a second ledger with its own bound payer wallet, where a signature is displaced by a payment's own reference and then withdrawn (see "If a signature is displaced"). If it does not pass, do not start the real run. See `scripts/rehearsal/LAST_RUN.txt` for what a passing run looks like.

## What you need

| Need | Detail |
|---|---|
| Tools | Foundry (`cast`, `forge`), Node 22+, pnpm, `jq`. This repo checked out and `pnpm install` done. |
| Treasury wallet | An address you control. It is the ledger **owner**, the **payer** and the allocation **signer**. |
| Gas | QIE for gas: **about 0.5 QIE** is a generous margin. The whole run is 1 deploy + 1 payer binding + 3 QUSDC transfers + 1 anchor. Check each cost before you send: `forge script ...` without `--broadcast` prints the deploy gas, and `cast estimate` works for the others. (The rehearsal transcript lists the gas used on anvil with the mock token; the real QUSDC will differ.) |
| QUSDC | **About 15 QUSDC** in the treasury (the scenarios move 5.00 + 2.50 + 2.50 = 10.00; the rest is margin). |
| Supplier address | A **second address you control**, so the money stays yours. It receives the payments. It must differ from the treasury. |

## 0. Create the keystore (once). **[READ ONLY]**

Type the private key yourself when `cast` asks. **Never paste a key into a chat, a file, a shell history line or a screenshot.**

```sh
cast wallet import qie-treasury --interactive
```

It stores an encrypted keystore at `~/.foundry/keystores/qie-treasury`; you will be asked its password each time a command signs. A hardware wallet works too: replace `--account qie-treasury` with `--ledger` everywhere below (and pass `--cast-signer="--ledger"` to the RemitWeft commands instead of `--account`).

**Every printed `cast send` carries `--from <address>`**: the paying wallet for a payment and for `bindPayer`, the ledger owner for the anchor. Cast checks it against the keystore (or ledger, or key) you named and **refuses to send when they are different accounts**, with `Error: The specified sender via CLI/env vars does not match the sender configured via the hardware wallet's HD Path.` and exit code 1 (the wording mentions a hardware wallet, but it is the same check for a keystore). Nothing is sent. This is what stops the wrong keystore from making the *permanent* `bindPayer` for the wrong wallet: if you see that error, you picked the wrong keystore; do not remove `--from`.

## 1. Set up the shell. **[READ ONLY]**

```sh
export RPC=https://rpc1mainnet.qie.digital
export QUSDC=0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5
export KS=qie-treasury
export TREASURY=$(cast wallet address --account $KS)        # asks for the keystore password
export SUPPLIER=0x...                                       # your SECOND address
export REPO=$PWD                                            # the repository root
pnpm --filter remitweft build                               # makes packages/cli/dist/remitweft.mjs
remitweft() { node "$REPO/packages/cli/dist/remitweft.mjs" "$@"; }   # works from any directory

cast chain-id --rpc-url $RPC                                # must print 1990
cast balance $TREASURY --rpc-url $RPC --ether               # QIE for gas
cast call $QUSDC "balanceOf(address)(uint256)" $TREASURY --rpc-url $RPC   # base units: 15 QUSDC = 15000000
cast call $QUSDC "decimals()(uint8)" --rpc-url $RPC         # must print 6
```

Stop here if the chain id is not 1990, or either balance is too low.

If a later `cast send` is refused for its transaction type, add `--legacy` to that command, and pass `--legacy` to the RemitWeft commands so the printed lines include it from then on (see "What can go wrong").

## 2. Deploy ReportAnchor. **[SPENDS FUNDS: gas]**

Simulate first (sends nothing; runs against live state):

```sh
cd contracts
forge script script/Deploy.s.sol:Deploy --rpc-url $RPC --account $KS
```

Then deploy for real (add `--legacy` only if needed):

```sh
forge script script/Deploy.s.sol:Deploy --rpc-url $RPC --account $KS --broadcast
cd ..
```

Read the address from the line `ReportAnchor   : 0x...` (also in `contracts/broadcast/Deploy.s.sol/1990/run-latest.json`):

```sh
export ANCHOR=0x...                                            # the printed address
cast call $ANCHOR "VERSION()(string)" --rpc-url $RPC           # must print "remitweft.anchor/v1"
```

**Record:** the ReportAnchor address and the deploy transaction hash (from `run-latest.json` or the forge output).

## 3. Make your copies of the sample invoices. **[READ ONLY]**

The samples use test addresses and 50.00. Substitute your accounts and scale to 5.00 (this keeps the "SAMPLE ... NOT processed by the QIE ISO 20022 gateway" comment in the file):

```sh
mkdir -p run && cd run
T=$(printf '%s' $TREASURY | tr 'A-F' 'a-f'); S=$(printf '%s' $SUPPLIER | tr 'A-F' 'a-f')
for f in two-equal-invoices partial-payments; do
  sed -e "s#0x8a2c50c08d5e69a37fe905f605563a409500faaa#$T#g" \
      -e "s#0xcbabae49e915abe7449f8469b5668de4c4165e26#$S#g" \
      -e 's#>50\.00<#>5.00<#g' -e 's#>100\.00<#>10.00<#g' ../fixtures/sample/$f.xml > $f.xml
done
grep -c "NOT processed by the QIE ISO 20022 gateway" *.xml     # 1 for each file
```

All remaining commands run inside `run/` (it holds your ledger, requests and report).

## 4. Create the ledger and import. **[READ ONLY]**

```sh
remitweft init --owner $TREASURY --payer $TREASURY --signer $TREASURY --verifier $ANCHOR --mode mainnet
remitweft import two-equal-invoices.xml --source sample     # INV-A 5.00, INV-B 5.00
remitweft import partial-payments.xml   --source sample     # INV-P 5.00
```

`init` prints the **ledgerId** and a random **salt** (kept in `remitweft.ledger.json`). **Write the salt down, and keep `remitweft.ledger.json` safe**: step 5 binds your payer wallet to this ledger id *permanently*, and the ledger id is `keccak256(owner, salt)`. If you ever lose the workspace, `remitweft init ... --salt <the salt you wrote down>` gives the same ledger id; a different salt is a different ledger and the bound wallet could not be used with it. The owner must be the account that will anchor: the ledger id is derived from the sender, so anchoring from any other account writes to a different ledger. Importing the same file again changes nothing.

`--verifier` is the ReportAnchor you deployed in step 2. It is required until the contract address is pinned in this build (`REPORT_ANCHOR` in `packages/core/src/constants.ts`, see the last step); once it is pinned, leave `--verifier` out and `init` uses the pinned address, and refuses a different one for a mainnet ledger. The output says which case you are in.

## 5. Bind the paying wallet to this ledger. **[SPENDS FUNDS: gas]  PERMANENT**

The verifier only believes a payer if the wallet itself said, on chain, which ledger it pays for (the rehearsal runs this step against the real contract on anvil). This is one transaction from the paying wallet (here the treasury) that calls `bindPayer(ledgerId)` on your ReportAnchor. **It cannot be undone: one wallet belongs to exactly one ledger, forever, and only that wallet can make the call.** So bind the wallet you really mean to pay from, with the ledger you really mean to use, and do not run this twice for different ledgers (the second would revert, and that wallet could never serve the new ledger).

```sh
remitweft payer status                        # now: NOT bound (and `status` / `report build` will warn or refuse until it is)
remitweft payer bind --account $KS            # prints the exact command; sends nothing
```

`payer bind` prints one line per payer of the ledger, of this shape (run it from that payer's own wallet):

```text
cast send <ANCHOR> "bindPayer(bytes32)" <ledgerId> --rpc-url https://rpc1mainnet.qie.digital --from <the payer's address> --account qie-treasury
```

**Run the printed line.** Note the transaction hash. After 2 confirmations:

```sh
remitweft payer status                        # must say: bound to this ledger
cast call $ANCHOR "ledgerOfPayer(address)(bytes32)" $TREASURY --rpc-url $RPC    # must print the ledgerId
```

If `payer status` says the wallet is bound to a **different** ledger, that wallet can never be used for this ledger: start again (new `init`) with another wallet as `--payer`.

## 6. Scenario A: one plain 5.00 payment against two equal 5.00 invoices. **[SPENDS FUNDS: 5.00 QUSDC + gas]**

```sh
remitweft pay INV-A --plain --amount 5.00 --account $KS
```

It prints the calldata (68 bytes) and a `cast send ... --rpc-url ... --account qie-treasury` line. **Run that printed line.** Note the transaction hash. This payment carries no reference, so it is genuinely ambiguous between INV-A and INV-B.

## 7. Scenario B: two 2.50 payments carrying INV-P's reference. **[SPENDS FUNDS: 5.00 QUSDC + gas]**

```sh
remitweft pay INV-P --amount 2.50 --account $KS      # run the printed cast send
remitweft pay INV-P --amount 2.50 --account $KS      # run the printed cast send again
```

Each prints 88 bytes of calldata (`transfer` + `RWFT` + INV-P's UETR). **Run each printed line** and note both hashes.

## 8. Read the payments back from the chain. **[READ ONLY]**

Wait until each transaction has **2 confirmations** (the reader refuses earlier and says so; just run it again), then, with no `--rpc` so both QIE RPCs are used and cross-checked:

```sh
remitweft event add <hash of the plain payment>
remitweft event add <hash of the first 2.50 payment>
remitweft event add <hash of the second 2.50 payment>
remitweft status
```

`status` also reads the payer binding from the chain and prints `payer binding: every payer is bound to this ledger`, or a loud `WARNING ... payer_not_bound` if not (`--offline` skips that read). You should see (this is the point of the whole demo):

- the plain 5.00 transfer: `reference none`, `AMBIGUOUS: could settle INV-A or INV-B`;
- INV-A and INV-B: `5.00 received, 5.00 still owed, allocation unresolved`;
- INV-P: `settled`, evidence `CHAIN`, zero signatures.

`event add` shows `read from 2 RPCs, which agree`. If it shows 1, one RPC was unreachable; that is not an error, but run it again later for the stronger check.

## 9. Allocate the plain transfer to INV-A. **[SIGN ONLY, free]**

```sh
remitweft allocate request --invoice INV-A --event <plain hash> --amount 5.00 --out inv-a.json --account $KS
remitweft allocate request --invoice INV-B --event <plain hash> --amount 5.00 --out inv-b.json --account $KS
```

Each writes EIP-712 typed data, prints what it says in words together with its **digest**, and prints `cast wallet sign --data '<the typed data>' --account qie-treasury` (the typed data is inline, so what you sign is exactly what was printed; no file is read at signing time). **Run both printed lines** (they ask for the keystore password and print a 65-byte signature; signing costs nothing and moves nothing). Then, with the digest each request printed:

```sh
remitweft allocate add --request inv-a.json --digest <INV-A digest> --signature <INV-A signature>    # accepted: INV-A settled by SIGNER
remitweft allocate add --request inv-b.json --digest <INV-B digest> --signature <INV-B signature>    # REJECTED: event_overallocated
```

`allocate add` recomputes the request file's digest and refuses (`request_changed`) unless it is the digest that was printed: a file swapped between the printout and `add` is never recorded.

The second is rejected on purpose: one 5.00 transfer cannot settle two 5.00 invoices. (`--event <hash>` is enough because the ledger holds exactly one transfer from that transaction; write `<hash>:<logIndex>` to be explicit.) Then `remitweft status` shows INV-A `settled` by `SIGNER`, INV-B untouched.

## 10. Build the report and anchor it. **[SPENDS FUNDS: gas]**

```sh
remitweft report build --out report.json --account $KS
```

It first runs the engine's rules on the workspace file and refuses on any failure (an edited or damaged `remitweft.ledger.json` is never anchored), then **re-reads every transfer the report would cite from the chain** and refuses unless each one matches the workspace field by field (`events_not_confirmed`: the workspace is a cache, the chain is the fact). Then it checks that every payer is bound to this ledger and **refuses if not** ("the verifier will reject this report: payer_not_bound"; `--allow-unbound` overrides, only for a report you will not anchor). It also refuses while the ledger has a displaced signature (see "If a signature is displaced"). It reads `latestSeq` from your ReportAnchor (0 on a new ledger, so seq 1) and prints the report hash and the exact anchor command:

```text
cast send <ANCHOR> "anchor(bytes32,bytes32,uint64)" <salt> <hash> 1 --rpc-url https://rpc1mainnet.qie.digital --account qie-treasury
```

**Run that printed line from the treasury account** (it carries `--from <the ledger owner>`, so cast refuses any other account). Wait for 2 confirmations, then read it back; it must print exactly the report hash:

```sh
LID=<the ledgerId printed by init>
cast call $ANCHOR "anchorOf(bytes32,uint64)(bytes32)" $LID 1 --rpc-url $RPC
cast call $ANCHOR "latestSeq(bytes32)(uint64)" $LID --rpc-url $RPC        # 1
cast keccak "$(cat report.json)"                                          # also the report hash
```

`report.json` holds exactly the bytes that were hashed (canonical JSON, no trailing newline), so the last command, the printed hash and `anchorOf` all agree. Keep `report.json` unchanged from here on.

## 11. Verify as an outsider. **[READ ONLY]**

```sh
pnpm verify report.json --anchor $ANCHOR
```

`--anchor` names the ReportAnchor you trust; it is needed until your deployed address is pinned in the build (next step). **Before it is pinned, a good report exits 3, not 0**: the last line reads `VALID (registry supplied by you, not pinned)`, which means the report checks out against the registry you named, and that only you vouch for that registry. Exit `0` (a bare `VALID`) comes only once the address is pinned in the build and you run plain `pnpm verify report.json`, where a report naming any other contract is rejected. `1` is INVALID and `2` is "could not be determined". Record the exit code and the last line with the output. (The verifier is a separate package; this runbook only names the command. It needs no wallet, key or gas. The local rehearsal runs it with `--anchor` against its own node and expects exit 3 with `VALID (registry supplied by you, not pinned; local chain)`.)

## 12. Send the deployed ReportAnchor address back. **[READ ONLY]**

Send the ReportAnchor address from step 2 to the project lead so it can be committed as `REPORT_ANCHOR` in `packages/core/src/constants.ts` (the same commit that records the deployment). Until that is done, `remitweft init` needs `--verifier`, and anyone verifying your report needs `--anchor <address>`.

## What to record for the submission

| Item | Where from |
|---|---|
| ReportAnchor address | step 2 |
| ReportAnchor deploy tx hash | step 2 (`run-latest.json`) |
| Treasury address, supplier address | step 1 |
| Ledger id and salt | step 4 (`init` output, `remitweft.ledger.json`) |
| `bindPayer` tx hash, and `payer status` saying "bound to this ledger" | step 5 |
| Plain 5.00 payment tx hash | step 6 |
| Two 2.50 payment tx hashes (88-byte calldata) | step 7 |
| Anchor tx hash and the anchored report hash | step 10 |
| `report.json` (unchanged) | step 10 |
| Output of `remitweft status` (the unresolved, ambiguous and settled cases) | steps 8 and 9 |
| Output of `pnpm verify report.json --anchor $ANCHOR` | step 11 |

Explorer pages: `https://mainnet.qie.digital/tx/<hash>` for each transaction hash.

## If a signature is displaced

A payment that carries an invoice's reference always counts for that invoice, and a signature can never take it away (SPEC §6.2). If you signed a payment for invoice A *before* invoice B (whose reference the payment carries) was imported, then importing B displaces your signature. `remitweft status` says so in plain words:

```text
Signature for INV-A is displaced: this payment carries INV-B's reference. Withdraw it with `remitweft allocate remove --invoice-key 0x<64 hex digits> --event <tx>:<log>`.
```

Until you withdraw it, `report build` refuses (`reference_displaced`). Run the printed `allocate remove` command: it withdraws only a signed allocation from your draft (never a chain reference), and a report you already anchored is unaffected. The rehearsal does exactly this.

A signature can also fail to fit with no reference involved at all (it asks for more than the transfer has left, or than the invoice is still owed). `status` then says `Signature for INV-A does not fit: ... No payment reference is involved; it counts for nothing.` with the same kind of `allocate remove` command, and the report is blocked in the same way. The CLI itself never records such a signature (`allocate add` refuses it), so you only meet this one if the workspace file was edited by hand.

The command names the invoice by its key, not its free-text id: ids come from the file you imported and may contain characters a shell treats as code, so no printed command contains one. The key is `0x` plus 64 hex digits (`remitweft status --json` shows each invoice's `invoiceKey`); the printed line already has the right one.

## What can go wrong

| Symptom | Cause | What to do |
|---|---|---|
| `cast send` rejected for transaction type or fee (a message about EIP-1559, `max fee`, or an unsupported type) | the node wants a legacy (type 0) transaction | add `--legacy` to that command. For the printed lines, pass `--legacy` to the RemitWeft command (`remitweft pay ... --legacy`, `remitweft report build ... --legacy`). For `forge script` add `--legacy` too. (No real broadcast has been run from this repo yet, so whether QIE needs this is untested: try without it first.) |
| `event add` says `not_enough_confirmations` | the transaction has fewer than 2 confirmations | wait a few blocks, run it again. It records nothing until it passes. |
| `rpc_unavailable`, timeouts, `429` or bursts rejected | the public QIE RPCs rate-limit | the CLI already spaces and retries requests. Wait 30 seconds and run the command again (it is idempotent). To use one RPC, pass `--rpc https://evm-rpc.qie.digital`. |
| `sources disagree` | the two RPCs gave different answers (one is a block behind) | wait a minute and retry; do not override it. |
| `wrong_chain` | an RPC is not chain 1990 | fix `RPC`; the CLI only reads chain 1990. |
| `tx_not_found` right after sending | the node has not indexed it yet, or the hash is wrong | wait; check the hash on the explorer. |
| `report build` says `there is no contract at ...` | `--verifier` given to `init` is not your ReportAnchor, or the deploy is not confirmed yet | check `cast code $ANCHOR --rpc-url $RPC` is not `0x`; if the address is wrong run `remitweft init ... --force` with the right one (this discards the imported data; re-import). |
| `report build` says `cannot read the anchor chain` | the RPC could not be read | retry; or pass `--seq 1` (first report) / `--seq N --prev <hash at N-1>` yourself, then you vouch for them. |
| the anchor `cast send` reverts with `SeqMismatch(expected, got)` (selector `0x43a65bc8`) | someone anchored since you built the report, or you built it before an earlier anchor was visible | wait 2 confirmations, run `report build` again (new file, new nonce) and anchor that one. |
| `anchorOf` prints all zeros | not 2 confirmations yet, or you anchored from a different account than the ledger owner | wait; check the sender is `$TREASURY`. Anchoring from another account creates a different ledger and cannot be undone. |
| `anchor` reverts with `EmptyHash` (selector `0x70df377c`) | a zero hash was passed | use the exact printed line. |
| `payer status` / `status` say a payer "is a contract wallet" | the payer address holds contract code (a multisig, a smart account), so `bindPayer` was sent through that contract | a note, not an error: a guarded multisig (such as Safe) is a fine payer; make sure the contract's call policy is not open to anyone (an open relay can be bound by anyone). The run itself uses an ordinary key wallet. |
| `payer status` / `report build` say `payer_not_bound` | a payer wallet has not called `bindPayer` yet (or 2 confirmations have not passed) | step 5; wait for 2 confirmations; `remitweft payer status` |
| `payer status` says bound to a **different** ledger | that wallet is bound forever to another ledger id (an earlier `init` with another salt) | it cannot be rebound: if the earlier ledger was a mistake, use another wallet as `--payer` with a fresh `init`; if you only lost the workspace, `init` again with the original `--salt` |
| the `bindPayer` `cast send` reverts with `PayerAlreadyBound(bytes32)` (selector `0x7aabfdf0`) or `EmptyLedger()` (selector `0x574e9696`) | the wallet is already bound, or a zero ledger id was passed | `remitweft payer status`; use the exact printed line. (Both selectors were seen in the anvil rehearsal: a second bind fails with `PayerAlreadyBound`.) |
| `import` shows `duplicate_uetr` for an invoice | its UETR already belongs to another invoice in this ledger (a UETR must be unique per ledger) | fix the file so each invoice has its own UETR, or leave the duplicate out; nothing was imported for it |
| `status` shows `Signature for ... is displaced` / `report build` says `reference_displaced` | a payment's own reference now claims what you had signed | see "If a signature is displaced" above |
| `init` says `--verifier is required` | the ReportAnchor address is not pinned in this build yet | pass `--verifier $ANCHOR` |
| `init` says the verifier "is not the ReportAnchor pinned in this build" | a mainnet ledger must name the pinned contract | leave `--verifier` out; a rehearsal against a local node uses `--local-fixture` (on every command) instead |
| `init` says the address is not valid | mixed-case address with a wrong checksum | paste it exactly as `cast` printed it, or use all lowercase. |
| `cast` says `The specified sender via CLI/env vars does not match the sender configured via the hardware wallet's HD Path` | the keystore/ledger/key you gave is not the account the printed line names in `--from` | use the keystore of the address named in the line above it (`Send it FROM ...`); nothing was sent |
| `pay`, `payer bind`, `allocate request` or `report build` says `this workspace fails the engine's own consistency rules` | `remitweft.ledger.json` was edited by hand or is damaged (the codes say how: `instruction_hash_mismatch`, `bad_signature`, `wrong_verifier`, ...) | do not use it: restore a copy you trust, or re-create it with `init`, `import`, `event add`. `remitweft status` shows the failures at the top |
| `report build` says `the chain does not confirm every transfer this ledger cites` | a recorded transfer is not on the chain (or differs from it), or the RPCs could not be read | read the line for the transfer; try again if it says the RPC was unreachable; otherwise the workspace was edited, or the chain reorganised |
| `... could mean 2 different invoices, so nothing was done` | the name you typed fits more than one invoice | pick one with `--invoice-key <invoiceKey>` (the message lists the keys) |
| `allocate add` says `the request file is not the request you were shown` | the request file changed after `allocate request` printed its digest | run `allocate request` again and use its digest |
| `Keystore file ... does not exist` | wrong `KS` name | `ls ~/.foundry/keystores`; use `--account <that name>`. |
| `insufficient funds` | not enough QIE for gas, or not enough QUSDC | top up; check step 1 balances. |
| `cannot allocate: ... event_overallocated` | the transfer is already allocated (this is the intended rejection for INV-B) | none: it is the engine doing its job. |
| a command prints `LOCAL FIXTURE MODE` | the ledger was created as a rehearsal (`--local-fixture`) | for the real run use `init` without it (`--mode mainnet` is the default); never add `--local-fixture` to a real ledger. |
| a command says `... is a LOCAL FIXTURE rehearsal, but this command was not given --local-fixture` (`mode_not_allowed`) | the workspace file says `local-fixture` and you did not: on a real ledger the file was edited (anyone who can edit it could flip the mode to switch off the registry check) | do not use the file; re-create it with `init`. If it really is a rehearsal, add `--local-fixture` and `--rpc http://127.0.0.1:<port>`. |
| a command says `--local-fixture only works against a node on this machine` (`rpc_not_loopback`) | a rehearsal workspace was pointed at a real RPC (or no `--rpc`, which means the QIE one) | give `--rpc http://127.0.0.1:<port>`; a real ledger needs no `--local-fixture` at all. |

## Rules this run keeps

- No key is ever read, stored or logged by RemitWeft; you sign every transaction yourself with `cast`.
- The invoices are imported as `sample` and are never described as gateway-processed.
- The report is built from what the chain says (the 2-confirmation, QUSDC-only, chain-1990 reader) plus signatures from the ledger's signers. Nothing is marked paid on amount alone.
