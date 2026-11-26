# ReportAnchor

Append-only on-chain registry of report commitments for RemitWeft (spec: `docs/SPEC.md` section 7).
A treasury anchors `keccak256(utf8(canonicalJson(report)))`; anyone can later read it back and
compare it with a disclosed report. Only hashes go on chain, never report data. Paying wallets can
also bind themselves, once and exclusively, to one ledger.

```
anchor(bytes32 ledgerSalt, bytes32 reportHash, uint64 expectedSeq)
  ledgerId = keccak256(abi.encode(msg.sender, ledgerSalt))
  requires reportHash != 0                (else EmptyHash)
  requires expectedSeq == latestSeq + 1   (else SeqMismatch(expected, got))
  emits    Anchored(bytes32 indexed ledgerId, uint64 indexed seq, bytes32 reportHash, address indexed owner)

anchorOf(bytes32 ledgerId, uint64 seq) -> bytes32   (0 if none)
latestSeq(bytes32 ledgerId)            -> uint64    (0 if none)
ledgerIdFor(address owner, bytes32 salt) -> bytes32 (pure)

bindPayer(bytes32 ledgerId)            // called BY THE PAYING WALLET itself
  requires ledgerId != 0                          (else EmptyLedger)
  requires wallet not already bound               (else PayerAlreadyBound(current))
  emits    PayerBound(address indexed payer, bytes32 indexed ledgerId)
ledgerOfPayer(address payer)           -> bytes32   (0 = unbound)

VERSION = "remitweft.anchor/v1"
```

No owner, admin, upgrade, pause, `payable`, `receive`, `fallback`, token handling, external calls or
`selfdestruct`. Because `msg.sender` is inside the `ledgerId` preimage, nobody can write to another
address's ledger: the same salt from a different sender is simply a different ledger.

### Payer binding

`ledger.payers` inside a report is self-declared by the treasury. On its own it lets a treasury
(a) list another customer's wallet and claim that customer's payment to the same supplier, and
(b) count one transfer in two ledgers of the same owner. `bindPayer` closes both: only the paying
wallet itself can write its entry (there is no payer argument), once, with no unbind or rebind. A
verifier requires `ledgerOfPayer(wallet) == ledgerId` for every wallet a report lists.

- The ledger need not exist yet and the ledger owner's consent is not needed. A wallet binding
  itself to someone's ledger gives that ledger nothing unless its report also lists the wallet.
- Contract wallets work: the wallet contract makes the call, so it is the bound address.
- Deliberate v1 limit: one paying wallet belongs to exactly one ledger, forever. A wallet that pays
  for several entities needs one wallet per ledger, and a wallet bound to a wrong ledger id stays
  that way, so use a fresh wallet to correct a mistake.
- Bind BEFORE the ledger's first report is anchored.

### Pin the address, not the code

Anyone can deploy a contract that answers this ABI, or even byte-identical runtime code whose
constructor forged the storage (anchors and payer bindings alike). Pinning the runtime code hash
is therefore not enough. Verifiers must pin the ADDRESS of the one canonical deployment. After
deployment, set it as `REPORT_ANCHOR` in `packages/core/src/constants.ts`.
`test/ReviewFakeAnchor.t.sol` keeps this as a regression test.

Compiler settings (`foundry.toml`): solc 0.8.28, `evm_version = "paris"` (no PUSH0, no Cancun
opcodes; checked on the built bytecode), optimizer on at 200 runs, `via_ir` off.

Storage layout is append-only: slot 0 `_latestSeq`, slot 1 `_anchors`, slot 2 `_ledgerOfPayer`.
The lookalike regression test writes those slots directly, so do not reorder them.

## Layout

| Path | What |
|---|---|
| `src/ReportAnchor.sol` | the contract |
| `test/ReportAnchor.t.sol` | 42 tests (35 unit, 7 fuzz at 1000 runs each) |
| `test/ReviewFakeAnchor.t.sol` | 3 regression tests: why the address is pinned (lookalike contracts) |
| `script/Deploy.s.sol` | deploy script; reads nothing secret |
| `abi/ReportAnchor.json` | ABI only, from `forge inspect ReportAnchor abi --json` |
| `lib/forge-std` | vendored forge-std v1.17.0 (committed so a fresh clone builds offline) |
| `.env.example` | non-secret variable names used by the commands below |

## Build and test

```sh
cd contracts
forge build
forge test -vv
forge fmt --check
```

`lib/forge-std` is committed (about 1.3 MB), so these work in a fresh clone with no install step.
To re-vendor it: `rm -rf lib/forge-std && forge install --no-git foundry-rs/forge-std@v1.17.0`.

Regenerate the ABI after any interface change:

```sh
forge inspect ReportAnchor abi --json > abi/ReportAnchor.json
```

## Cross-check vector (TypeScript side must match)

`packages/core` derives ledger ids with `ledgerIdOf` (`keccak256(abi.encode(address, bytes32))`).
Shared vector, hard-coded in `test_ledgerId_crossCheckVector`:

```sh
cast keccak $(cast abi-encode "f(address,bytes32)" \
  0x0000000000000000000000000000000000000001 \
  0x0000000000000000000000000000000000000000000000000000000000000002)
# 0xe90b7bceb6e7df5418fb78d8ee546e97c83a08bbccc01a0644d599ccd2a7c2e0
```

| owner | salt | ledgerId |
|---|---|---|
| `0x0000000000000000000000000000000000000001` | `0x00..02` (32 bytes) | `0xe90b7bceb6e7df5418fb78d8ee546e97c83a08bbccc01a0644d599ccd2a7c2e0` |

Verified equal to viem's `keccak256(encodeAbiParameters([{type:"address"},{type:"bytes32"}], [...]))`,
the same expression `ledgerIdOf` uses.

## Selectors and events

| Item | Selector / topic0 |
|---|---|
| `anchor(bytes32,bytes32,uint64)` | `0x15954b2c` |
| `bindPayer(bytes32)` | `0xa0d413a7` |
| `ledgerOfPayer(address)` | `0xc8b41bb2` |
| error `EmptyLedger()` | `0x574e9696` |
| error `PayerAlreadyBound(bytes32)` | `0x7aabfdf0` |
| error `EmptyHash()` | `0x70df377c` |
| error `SeqMismatch(uint64,uint64)` | `0x43a65bc8` |
| event `Anchored(bytes32,uint64,bytes32,address)` | `0x7196d6002b555d592bc808cc522b6e167501be1b6185fd206cd187b7330acf7a` |
| event `PayerBound(address,bytes32)` | `0x3d13b1e571d2bd71dd08a0808da62bcc232110151554d23144a84fc6124c1568` |

`Anchored`: topics 1 to 3 are `ledgerId`, `seq`, `owner`; `data` is the 32-byte `reportHash`.
`PayerBound`: topic1 is `payer`, topic2 is `ledgerId`; `data` is empty. QIE caps `eth_getLogs` at
10 000 blocks, so verifiers should read `anchorOf`, `latestSeq` and `ledgerOfPayer` directly
instead of scanning logs.

## Deploy to QIE mainnet (chain 1990)

- RPC: `https://rpc1mainnet.qie.digital`
- Explorer: `https://mainnet.qie.digital`

The deploy script never reads a key. The operator supplies the signer on the command line. Create a
Foundry keystore once (it prompts for the key; nothing is stored in this repo):

```sh
cast wallet import qie-deployer --interactive
```

Simulate first (no `--broadcast`: runs against live RPC state, sends nothing):

```sh
forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://rpc1mainnet.qie.digital \
  --account qie-deployer
```

Then deploy for real (a hardware wallet works too: replace `--account qie-deployer` with `--ledger`):

```sh
forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://rpc1mainnet.qie.digital \
  --account qie-deployer \
  --broadcast
```

The script logs `ReportAnchor   : 0x...`; the same address is in
`broadcast/Deploy.s.sol/1990/run-latest.json`. Put it in `.env` as `REPORT_ANCHOR_ADDRESS` and pin
it as `REPORT_ANCHOR` in `packages/core/src/constants.ts` (see "Pin the address" above).
If the node rejects the default EIP-1559 transaction type, add `--legacy`. This was not needed
for the read-only checks below (the node reports a `baseFeePerGas`) but a real broadcast has not
been run from this lane.

### Step 1: each paying wallet binds itself (BEFORE the report is anchored)

Each wallet that will pay the ledger's invoices sends this itself, from that wallet. Nobody else can
do it for them. It is permanent, so double-check the ledger id first.

```sh
export RPC=https://rpc1mainnet.qie.digital
export ANCHOR=0x...                       # the pinned, deployed address
export OWNER=0x...                        # the treasury address that will anchor reports
export SALT=$(cast keccak "remitweft/<your-ledger-name>")
LID=$(cast call $ANCHOR "ledgerIdFor(address,bytes32)(bytes32)" $OWNER $SALT --rpc-url $RPC)

# run once per paying wallet, signed by that wallet:
cast send $ANCHOR "bindPayer(bytes32)" $LID --rpc-url $RPC --account <payer-keystore>

# read back (no wallet, no gas); 0x00..00 means unbound:
cast call $ANCHOR "ledgerOfPayer(address)(bytes32)" <payer-address> --rpc-url $RPC
```

### Step 2: the treasury anchors a report (the owner signs; `seq` must be `latestSeq + 1`)

```sh
export HASH=0x...                         # keccak256(utf8(canonicalJson(report)))
NEXT=$(( $(cast call $ANCHOR "latestSeq(bytes32)(uint64)" $LID --rpc-url $RPC) + 1 ))

cast send $ANCHOR "anchor(bytes32,bytes32,uint64)" $SALT $HASH $NEXT \
  --rpc-url $RPC --account qie-deployer
```

Read back (no wallet, no gas):

```sh
cast call $ANCHOR "VERSION()(string)"                          --rpc-url $RPC
cast call $ANCHOR "latestSeq(bytes32)(uint64)"        $LID     --rpc-url $RPC
cast call $ANCHOR "anchorOf(bytes32,uint64)(bytes32)" $LID 1   --rpc-url $RPC
```

Explorer source verification was not attempted. The inputs needed to reproduce the bytecode are in
`foundry.toml` (solc 0.8.28, optimizer 200 runs, paris); `forge flatten src/ReportAnchor.sol`
produces a single file for manual submission.

### Read-only checks against QIE mainnet (no transaction sent), 2026-11-26

Re-run after adding payer binding:

```text
cast chain-id --rpc-url https://rpc1mainnet.qie.digital        -> 1990
cast call --rpc-url $RPC --from 0x..01 --create <creation bytecode>
        -> returned the runtime bytecode (2714 hex chars), byte-identical to
           `forge inspect ReportAnchor deployedBytecode`
cast estimate --rpc-url $RPC --from 0x..01 --create <creation bytecode>  -> 346008 gas
```

The `eth_call` create simulation shows QIE's EVM executes the paris-compiled constructor. Actual
deployment gas on anvil was 346 008, about 3.9e14 wei at the 1.125 gwei gas price the node
reported earlier.

## Local dry run on anvil (chain id 1990, paris hardfork)

Done 2026-11-26 on port 18546 with anvil 1.5.1, after adding payer binding. anvil's pre-funded
accounts are unlocked, so `--unlocked --sender` signs with no private key anywhere. Nothing was
sent to a real network. Roles: account 0 = treasury (ledger owner), account 1 = paying wallet,
account 2 = a second wallet that only binds itself, account 3 = never sends anything.

```sh
anvil --port 18546 --chain-id 1990 --hardfork paris &

forge script script/Deploy.s.sol:Deploy --rpc-url http://127.0.0.1:18546 \
  --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

```text
deployed: contract ReportAnchor 0x5FbDB2315678afecb367f032d93F642f64180aa3
  chainid        : 1990
  ReportAnchor   : 0x5FbDB2315678afecb367f032d93F642f64180aa3
  VERSION        : remitweft.anchor/v1
ONCHAIN EXECUTION COMPLETE & SUCCESSFUL.
deploy tx 0x273f6eb7a6bc58f8d5afea8fcea12b3739e5bca923f78fba778351f0a92049ae  (gasUsed 346008)
```

Bind the paying wallet, anchor, read back:

```sh
RPC=http://127.0.0.1:18546
C=0x5FbDB2315678afecb367f032d93F642f64180aa3
TREASURY=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
PAYER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
SALT=$(cast keccak "remitweft/demo-ledger")   # 0xcf3025269e71b0fbc712b3ce0117c379f6af223365394a58672d56dfde55f755
H1=$(cast keccak "report-v1")                 # 0x543a14d9ae54dcf00e855f4c08dd7c175a83667531a7fa8231430837e5695187

LID=$(cast call $C "ledgerIdFor(address,bytes32)(bytes32)" $TREASURY $SALT --rpc-url $RPC)
cast send $C "bindPayer(bytes32)" $LID --from $PAYER --unlocked --rpc-url $RPC
cast send $C "anchor(bytes32,bytes32,uint64)" $SALT $H1 1 --from $TREASURY --unlocked --rpc-url $RPC
```

```text
LEDGER_ID  0x2109e4a89f7ecee4668f226874856e3187d347da9d3b40aba6a8999214670d25
before     ledgerOfPayer(PAYER) -> 0x00..00 (unbound)
bindPayer  from PAYER   status 1 (success)  tx 0x9334cc20f3a556953b985cb7bf6321f014c9833d06f11ab615ca3c8912003aaf  gasUsed 45629
bindPayer  from account 2 (for itself)      tx 0x55e8592d55154df2af3e16fda272979f7e0fda09e7d7d75e26358798d9e457cc
anchor     seq 1 from TREASURY  status 1    tx 0x41300f398214df9377350d83532a497c11d2dfce1c0aee6f59f8d9d4962566ee  gasUsed 69762

ledgerOfPayer(PAYER)     -> 0x2109e4a8...0d25   (= LEDGER_ID)
ledgerOfPayer(account 2) -> 0x2109e4a8...0d25   (it sent its own bindPayer; only its own entry moved)
ledgerOfPayer(account 3) -> 0x00..00            (never called, still unbound)
ledgerOfPayer(TREASURY)  -> 0x00..00            (owning and anchoring a ledger does not bind the owner)
latestSeq(LEDGER_ID)     -> 1
anchorOf(LEDGER_ID, 1)   -> 0x543a14d9...5187   (= H1)
```

The `bindPayer` receipt carries one log: topic0 `0x3d13b1e5...1568`, topic1 =
`0x000000000000000000000000` + PAYER, topic2 = the ledger id, `data` = `0x`.

Rejections (cast refuses at gas estimation because the call reverts):

```text
bindPayer(LEDGER_ID) again from PAYER   -> PayerAlreadyBound(0x2109e4a8...0d25)  (selector 0x7aabfdf0)
bindPayer(keccak "other") from PAYER    -> PayerAlreadyBound(0x2109e4a8...0d25)  (reports the CURRENT binding)
bindPayer(0x00..00) from TREASURY       -> EmptyLedger                           (selector 0x574e9696)
```
