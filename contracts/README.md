# ReportAnchor

Append-only on-chain registry of report commitments for RemitWeft (spec: `docs/SPEC.md` section 7).
A treasury anchors `keccak256(utf8(canonicalJson(report)))`; anyone can later read it back and
compare it with a disclosed report. Only hashes go on chain, never report data.

```
anchor(bytes32 ledgerSalt, bytes32 reportHash, uint64 expectedSeq)
  ledgerId = keccak256(abi.encode(msg.sender, ledgerSalt))
  requires reportHash != 0                (else EmptyHash)
  requires expectedSeq == latestSeq + 1   (else SeqMismatch(expected, got))
  emits    Anchored(bytes32 indexed ledgerId, uint64 indexed seq, bytes32 reportHash, address indexed owner)

anchorOf(bytes32 ledgerId, uint64 seq) -> bytes32   (0 if none)
latestSeq(bytes32 ledgerId)            -> uint64    (0 if none)
ledgerIdFor(address owner, bytes32 salt) -> bytes32 (pure)
VERSION = "remitweft.anchor/v1"
```

No owner, admin, upgrade, pause, `payable`, `receive`, `fallback`, token handling, external calls or
`selfdestruct`. Because `msg.sender` is inside the `ledgerId` preimage, nobody can write to another
address's ledger: the same salt from a different sender is simply a different ledger.

Compiler settings (`foundry.toml`): solc 0.8.28, `evm_version = "paris"` (no PUSH0, no Cancun
opcodes; checked on the built bytecode), optimizer on at 200 runs, `via_ir` off.

## Layout

| Path | What |
|---|---|
| `src/ReportAnchor.sol` | the contract |
| `test/ReportAnchor.t.sol` | 25 tests (21 unit, 4 fuzz at 1000 runs each) |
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

## Event signature

`Anchored(bytes32,uint64,bytes32,address)` has topic0
`0x7196d6002b555d592bc808cc522b6e167501be1b6185fd206cd187b7330acf7a`; topics 1 to 3 are
`ledgerId`, `seq`, `owner`; `data` is the 32-byte `reportHash`. QIE caps `eth_getLogs` at 10 000
blocks, so verifiers should read `anchorOf` / `latestSeq` directly instead of scanning logs.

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
`broadcast/Deploy.s.sol/1990/run-latest.json`. Put it in `.env` as `REPORT_ANCHOR_ADDRESS`.
If the node rejects the default EIP-1559 transaction type, add `--legacy`. This was not needed
for the read-only checks below (the node reports a `baseFeePerGas`) but a real broadcast has not
been run from this lane.

Anchor a report (the operator signs; `seq` must be `latestSeq + 1`):

```sh
export RPC=https://rpc1mainnet.qie.digital
export ANCHOR=0x...                       # the deployed address
export SALT=$(cast keccak "remitweft/<your-ledger-name>")
export HASH=0x...                         # keccak256(utf8(canonicalJson(report)))
export OWNER=0x...                        # the signing address

LID=$(cast call $ANCHOR "ledgerIdFor(address,bytes32)(bytes32)" $OWNER $SALT --rpc-url $RPC)
NEXT=$(( $(cast call $ANCHOR "latestSeq(bytes32)(uint64)" $LID --rpc-url $RPC) + 1 ))

cast send $ANCHOR "anchor(bytes32,bytes32,uint64)" $SALT $HASH $NEXT \
  --rpc-url $RPC --account qie-deployer
```

Read back (no wallet, no gas):

```sh
cast call $ANCHOR "VERSION()(string)"                         --rpc-url $RPC
cast call $ANCHOR "latestSeq(bytes32)(uint64)"       $LID     --rpc-url $RPC
cast call $ANCHOR "anchorOf(bytes32,uint64)(bytes32)" $LID 1  --rpc-url $RPC
```

Explorer source verification was not attempted. The inputs needed to reproduce the bytecode are in
`foundry.toml` (solc 0.8.28, optimizer 200 runs, paris); `forge flatten src/ReportAnchor.sol`
produces a single file for manual submission.

### Read-only checks against QIE mainnet (no transaction sent), 2026-11-26

```text
cast chain-id --rpc-url https://rpc1mainnet.qie.digital        -> 1990
cast block latest ...                                          -> baseFeePerGas 1000000000
cast gas-price ...                                             -> 1125000000
cast call --rpc-url $RPC --from 0x..01 --create <creation bytecode>
        -> returned the runtime bytecode, byte-identical to `forge inspect ReportAnchor deployedBytecode`
cast estimate --rpc-url $RPC --from 0x..01 --create <creation bytecode>  -> 284705 gas
```

The `eth_call` create simulation shows QIE's EVM executes the paris-compiled constructor. Actual
deployment gas on anvil was 284 705, about 3.2e14 wei at 1.125 gwei.

## Local dry run on anvil (chain id 1990, paris hardfork)

Done 2026-11-26 on port 18545 with anvil 1.5.1. anvil's pre-funded accounts are unlocked, so
`--unlocked --sender` signs with no private key anywhere. Nothing was sent to a real network.

```sh
anvil --port 18545 --chain-id 1990 --hardfork paris &

forge script script/Deploy.s.sol:Deploy --rpc-url http://127.0.0.1:18545 \
  --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

```text
deployed: contract ReportAnchor 0x5FbDB2315678afecb367f032d93F642f64180aa3
  chainid        : 1990
  ReportAnchor   : 0x5FbDB2315678afecb367f032d93F642f64180aa3
  VERSION        : remitweft.anchor/v1
ONCHAIN EXECUTION COMPLETE & SUCCESSFUL.
deploy tx 0xa873e94a686edac9d3632d38fd8cac1fc9a6945b965f8f608365adde462752af  (gasUsed 284705)
```

Anchor twice and read back:

```sh
RPC=http://127.0.0.1:18545
ME=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
C=0x5FbDB2315678afecb367f032d93F642f64180aa3
SALT=$(cast keccak "remitweft/demo-ledger")   # 0xcf3025269e71b0fbc712b3ce0117c379f6af223365394a58672d56dfde55f755
H1=$(cast keccak "report-v1")                 # 0x543a14d9ae54dcf00e855f4c08dd7c175a83667531a7fa8231430837e5695187
H2=$(cast keccak "report-v2")                 # 0x454b4e951804e3780d94c5501b363b9c95c68a5a3d5f0c5c2ae3c40ad8ddba0a

LID=$(cast call $C "ledgerIdFor(address,bytes32)(bytes32)" $ME $SALT --rpc-url $RPC)
cast send $C "anchor(bytes32,bytes32,uint64)" $SALT $H1 1 --from $ME --unlocked --rpc-url $RPC
cast send $C "anchor(bytes32,bytes32,uint64)" $SALT $H2 2 --from $ME --unlocked --rpc-url $RPC
```

```text
LEDGER_ID  0x2109e4a89f7ecee4668f226874856e3187d347da9d3b40aba6a8999214670d25
seq 1      status 1 (success)  tx 0x6c3de54cafb4830ffe10ab8f6dce8a504d9326973513da2421ec44145f60c481  gasUsed 69739
seq 2      status 1 (success)  tx 0xb385338aeb104599a2c21c74336da9ff9240c1f50e6fe056122046f2e33b36b8  gasUsed 52639

cast call $C 'latestSeq(bytes32)(uint64)'        $LID     -> 2
cast call $C 'anchorOf(bytes32,uint64)(bytes32)' $LID 1   -> 0x543a14d9...5187   (= H1)
cast call $C 'anchorOf(bytes32,uint64)(bytes32)' $LID 2   -> 0x454b4e95...ba0a   (= H2)
cast call $C 'anchorOf(bytes32,uint64)(bytes32)' $LID 3   -> 0x000000...0000     (no such anchor)
cast call $C 'VERSION()(string)'                          -> "remitweft.anchor/v1"
```

The first anchor's receipt carries one log with topic0
`0x7196d600...cf7a`, topic1 = the ledger id, topic2 = `0x..01` (seq), topic3 = the sender, and
`data` = H1.

Rejections (cast refuses at gas estimation because the call reverts):

```text
anchor(SALT, H2, 2)   replay -> SeqMismatch(3, 2)   (selector 0x43a65bc8)
anchor(SALT, 0x00.., 3)      -> EmptyHash           (selector 0x70df377c)
```
