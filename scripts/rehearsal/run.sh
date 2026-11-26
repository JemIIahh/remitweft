#!/usr/bin/env bash
# RemitWeft zero-funds rehearsal: the whole treasury flow on a LOCAL anvil node, driven through the REAL CLI.
#
#   scripts/rehearsal/run.sh                                   # run it
#   TRANSCRIPT=scripts/rehearsal/LAST_RUN.txt scripts/rehearsal/run.sh    # run it and keep the transcript
#   REHEARSAL_PORT=18545 scripts/rehearsal/run.sh              # insist on one port (fails if it is taken)
#
# The port: by default the first FREE port from 8545 upward (8545 when nothing is there), so a node that someone else is
# running is never used or disturbed. REHEARSAL_PORT=N insists on N and fails if N is taken. Before anything is sent, the
# script proves the node it talks to is the one it started itself (see "own the node" below).
#
# What it proves, on a real EVM node (anvil, chain id 1990, paris hardfork):
#   - the 88-byte calldata `transfer(to, amount) || "RWFT" || UETR` really executes, and the chain reader reads the
#     reference back from the transaction input (a plain 68-byte transfer carries none);
#   - init -> import -> payer bind -> pay -> event add -> status -> allocate -> report build -> anchor, using the printed
#     `cast` lines; the paying wallet binds itself to the ledger on chain first (SPEC §7) and `report build` refuses until
#     it has;
#   - S1 (two equal invoices + one plain transfer = unresolved/ambiguous), S2 (second allocation of the same transfer
#     is rejected event_overallocated), S3 (one signed allocation), S4 (two referenced 2.50 transfers settle INV-P with
#     zero signatures), and `cast call anchorOf` equals the report hash;
#   - a negative act (SPEC §6.2), on a second ledger with its own payer wallet (bound on chain): a signature to INV-A on a
#     payment that carries INV-P's reference, then INV-P is imported: the signature is DISPLACED, `status` says so, the
#     report build is refused (`reference_displaced`), the printed `allocate remove --invoice-key ...` withdraws it, the
#     ledger is clean again, and its report builds, is anchored and the verifier exits 3 with the last line
#     `VALID (registry supplied by you, not pinned; local chain)`;
#   - the REAL verifier (`pnpm verify`, a separate read-only program) checks the anchored reports against this node, with
#     --anchor (a registry supplied by us, not pinned): exit 3, last line `VALID (registry supplied by you, not pinned; local chain)`;
#     a tampered copy is INVALID (exit 1);
#   - the second adversarial review's findings, each as a negative act that must be REFUSED: F1a a hand-edited creditorWallet
#     (pay, payer bind, allocate request, report build all refuse and print nothing), F1b a transfer that never happened
#     written into the workspace (status shows it unverified, report build re-reads the chain and refuses), F2 the printed
#     lines carry `--from <wallet>` so cast refuses another wallet's key (bind and pay), F4 an ambiguous invoice name, F5 a
#     swapped allocation request file (allocate add needs the digest that was displayed).
#
# NO FUNDS, NO REAL NETWORK, NO SECRET: the only keys are anvil's PUBLIC, well-known test accounts (derived below from
# the public default mnemonic; never use them anywhere real). Everything that would spend money is run against the
# local anvil only. The script stops ONLY the anvil it started, by exact PID (never pkill/killall).
set -euo pipefail

# --- optional transcript: re-run ourselves under tee --------------------------------------------------------------
if [[ -n "${TRANSCRIPT:-}" && -z "${REHEARSAL_TEE:-}" ]]; then
  export REHEARSAL_TEE=1
  set +e
  # the work directory is a random temp path: print it as $WORK so the transcript is stable and path-free
  "$0" "$@" 2>&1 | sed -E 's#[^ ]*/remitweft-rehearsal\.[A-Za-z0-9]+#$WORK#g' | tee "$TRANSCRIPT"
  rc=${PIPESTATUS[0]}
  exit "$rc"
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PORT=""   # chosen below (first free port from 8545 upward, or REHEARSAL_PORT)
RPC=""
MARKER="" # a random genesis timestamp this run gives its own anvil; only that anvil can report it
QUSDC="0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5" # the pinned QUSDC address the chain reader requires
# PUBLIC anvil default mnemonic (hardhat/anvil "test test ... junk"). Accounts 0 and 1 are the treasury and the supplier.
ANVIL_MNEMONIC="test test test test test test test test test test test junk"

PASS_COUNT=0
STEP=0
ANVIL_PID=""
WORK=""

say() { printf '%s\n' "$*"; }
step() { STEP=$((STEP + 1)); say ""; say "==> [$STEP] $*"; }
run() { say "    \$ $*"; }
fail() {
  say ""
  say "REHEARSAL FAIL (step $STEP): $*"
  exit 1
}
ok() { PASS_COUNT=$((PASS_COUNT + 1)); say "    ok: $*"; }
assert_eq() { # name actual expected
  [[ "$2" == "$3" ]] || fail "$1: expected [$3] but got [$2]"
  ok "$1 = $3"
}
assert_contains() { # name haystack needle
  [[ "$2" == *"$3"* ]] || fail "$1: expected output to contain [$3]. Output was: $2"
  ok "$1 contains [$3]"
}
jget() { jq -er "$1"; }

cleanup() {
  local rc=$?
  if [[ -n "$ANVIL_PID" ]]; then
    # exact PID only, and only if that PID is still the anvil we started on this port
    if ps -p "$ANVIL_PID" -o command= 2>/dev/null | grep -q -- "anvil.*--port ${PORT} "; then
      kill "$ANVIL_PID" 2>/dev/null || true
      wait "$ANVIL_PID" 2>/dev/null || true
      say ""
      say "stopped the anvil this script started (pid $ANVIL_PID)"
    fi
  fi
  [[ -n "$WORK" ]] && say "work directory (ledger, requests, report, anvil log): $WORK"
  exit "$rc"
}
trap cleanup EXIT

# --- preflight -----------------------------------------------------------------------------------------------------
for tool in anvil cast forge node pnpm jq nc; do
  command -v "$tool" >/dev/null 2>&1 || fail "missing tool: $tool"
done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Node 22+ is required"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/remitweft-rehearsal.XXXXXX")"

# --- the port: never assume one, never touch a node that is not ours ---------------------------------------------------
# A port is FREE only if nothing answers on it (nc) AND this machine can bind it (node, which also asks the OS).
port_free() { # port
  ! nc -z 127.0.0.1 "$1" 2>/dev/null && node -e '
    const s = require("net").createServer();
    s.once("error", () => process.exit(1));
    s.listen({ host: "127.0.0.1", port: Number(process.argv[1]), exclusive: true }, () => s.close(() => process.exit(0)));
  ' "$1"
}
first_free_port() { # from-port: first free port in [from, from+200)
  local p
  for ((p = $1; p < $1 + 200; p++)); do
    if port_free "$p"; then printf '%s' "$p"; return 0; fi
  done
  return 1
}
if [[ -n "${REHEARSAL_PORT:-}" ]]; then
  [[ "$REHEARSAL_PORT" =~ ^[0-9]+$ ]] && ((REHEARSAL_PORT >= 1024 && REHEARSAL_PORT <= 65535)) || fail "REHEARSAL_PORT must be a port number from 1024 to 65535, got [$REHEARSAL_PORT]"
  port_free "$REHEARSAL_PORT" || fail "REHEARSAL_PORT=$REHEARSAL_PORT is not free: something already answers on it. Not using it, not killing anything (it is not ours). Unset REHEARSAL_PORT to pick a free port automatically."
  PORT="$REHEARSAL_PORT"
  PORT_FIXED=1
else
  PORT="$(first_free_port 8545)" || fail "no free port found from 8545 to 8744"
  PORT_FIXED=0
fi
RPC="http://127.0.0.1:${PORT}"

say "RemitWeft zero-funds rehearsal"
say "  anvil $(anvil --version | head -1 | sed 's/^anvil Version: //'), cast $(cast --version | head -1 | sed 's/^cast Version: //'), forge $(forge --version | head -1 | sed 's/^forge Version: //'), node $(node -v)"
say "  local node: $RPC (chain id 1990). Keys: anvil's PUBLIC test accounts only. Nothing touches a real network."

TREASURY_KEY="$(cast wallet private-key --mnemonic "$ANVIL_MNEMONIC" --mnemonic-index 0)" # PUBLIC anvil key #0
export TREASURY_KEY
TREASURY="$(cast wallet address --private-key "$TREASURY_KEY")"
SUPPLIER="$(cast wallet address --mnemonic "$ANVIL_MNEMONIC" --mnemonic-index 1)"
TREASURY_LC="$(printf '%s' "$TREASURY" | tr 'A-F' 'a-f')"
SUPPLIER_LC="$(printf '%s' "$SUPPLIER" | tr 'A-F' 'a-f')"
say "  treasury (owner, payer, signer) $TREASURY   supplier $SUPPLIER"

# --- 1. build the CLI bundle, start anvil --------------------------------------------------------------------------
step "build the CLI bundle (packages/cli/dist/remitweft.mjs)"
run "pnpm --filter remitweft build"
(cd "$ROOT" && pnpm --silent --filter remitweft build >/dev/null) || fail "CLI build failed"
CLI="$ROOT/packages/cli/dist/remitweft.mjs"
[[ -x "$CLI" ]] || fail "bundle not found at $CLI"
head -1 "$CLI" | grep -q '^#!/usr/bin/env node' || fail "bundle has no shebang"
ok "single-file bundle with shebang: $(wc -c <"$CLI" | tr -d ' ') bytes, runs on bare Node $(node -v)"

step "build the verifier bundle (packages/verify/dist/cli.mjs): a separate read-only program that re-checks a report"
run "pnpm --filter remitweft-verify build"
(cd "$ROOT" && pnpm --silent --filter remitweft-verify build >/dev/null) || fail "could not build the verifier (packages/verify)"
VERIFY_CLI="$ROOT/packages/verify/dist/cli.mjs"
[[ -f "$VERIFY_CLI" ]] || fail "verifier bundle not found at $VERIFY_CLI"
node "$VERIFY_CLI" --help 2>&1 | grep -q -- '--anchor' || fail "the verifier has no --anchor flag: it cannot be told to trust this node's ReportAnchor"
ok "verifier bundle built, and it takes --anchor <the registry to trust>"

LEDGER="$WORK/remitweft.ledger.json"
rw() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$LEDGER"); }
# `rw` runs the bundle; $* shown for the transcript
show() { say "    \$ remitweft $*"; }

step "start anvil (chain id 1990, paris) on a free port, and prove the node is OURS before sending anything"
# own the node: this run gives its anvil a random genesis timestamp (MARKER). Nothing else can report it, so when
# block 0 shows it AND the pid we spawned is alive AND that pid is what listens on the port AND eth_chainId is 1990,
# the node on $RPC is ours and nobody else's. A bind race (someone grabbed the port after we looked) makes our anvil exit:
# we move to the next free port instead of talking to whoever got it.
OWNED=0
for attempt in 1 2 3 4 5; do
  RPC="http://127.0.0.1:${PORT}"
  MARKER="$(node -e 'console.log(require("crypto").randomInt(1600000000, 1750000000))')"
  say "    port $PORT (free), genesis timestamp marker $MARKER"
  anvil --chain-id 1990 --hardfork paris --port "$PORT" --host 127.0.0.1 --timestamp "$MARKER" --silent >"$WORK/anvil.log" 2>&1 &
  ANVIL_PID=$!
  state=waiting
  for _ in $(seq 1 60); do
    if ! kill -0 "$ANVIL_PID" 2>/dev/null; then state=exited; break; fi
    if [[ "$(cast chain-id --rpc-url "$RPC" 2>/dev/null || true)" == "1990" ]]; then state=answered; break; fi
    sleep 0.2
  done
  if [[ "$state" == "exited" ]]; then
    wait "$ANVIL_PID" 2>/dev/null || true
    ANVIL_PID=""
    [[ "$PORT_FIXED" == 0 ]] || fail "anvil could not start on REHEARSAL_PORT=$PORT (taken meanwhile?): $(cat "$WORK/anvil.log")"
    say "    anvil exited on port $PORT (taken meanwhile?): trying the next free port"
    PORT="$(first_free_port $((PORT + 1)))" || fail "no free port left"
    continue
  fi
  [[ "$state" == "answered" ]] || fail "anvil (pid $ANVIL_PID) did not answer on $RPC within 12 s: $(cat "$WORK/anvil.log")"
  OWNED=1
  break
done
[[ "$OWNED" == 1 ]] || fail "could not start our own anvil after 5 attempts"

# the three proofs, checked before the first state-changing call
kill -0 "$ANVIL_PID" 2>/dev/null || fail "the anvil this script started (pid $ANVIL_PID) is not running"
LISTENERS="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | tr '\n' ' ' || true)"
if [[ -n "${LISTENERS// /}" ]]; then
  case " $LISTENERS" in
    *" $ANVIL_PID "*) ok "the process listening on port $PORT is the anvil we started (pid $ANVIL_PID)" ;;
    *) fail "port $PORT is served by pid(s) [${LISTENERS}], not by the anvil this script started (pid $ANVIL_PID). Not using it." ;;
  esac
else
  ok "pid $ANVIL_PID is alive (the listener list was unavailable here, so the genesis marker below is the proof)"
fi
assert_eq "chain id" "$(cast chain-id --rpc-url "$RPC")" "1990"
assert_eq "genesis block timestamp = this run's marker (the node is ours)" "$(cast block 0 --field timestamp --rpc-url "$RPC")" "$MARKER"
say "    anvil pid $ANVIL_PID on $RPC (will be stopped by exact PID on exit)"

# --- 2. QUSDC stand-in at the pinned address, ReportAnchor ---------------------------------------------------------
step "put MockQUSDC (LOCAL REHEARSAL ONLY) at the pinned QUSDC address and fund the treasury with 100 QUSDC"
(cd "$ROOT/contracts" && FOUNDRY_OUT="$WORK/forge-out" FOUNDRY_CACHE_PATH="$WORK/forge-cache" forge build >/dev/null) || fail "forge build failed"
RUNTIME="$(jq -er '.deployedBytecode.object' "$WORK/forge-out/MockQUSDC.sol/MockQUSDC.json")"
run "cast rpc anvil_setCode $QUSDC <MockQUSDC runtime, ${#RUNTIME} hex chars>"
cast rpc anvil_setCode "$QUSDC" "$RUNTIME" --rpc-url "$RPC" >/dev/null
assert_eq "runtime code at the QUSDC address (keccak256)" "$(cast keccak "$(cast code "$QUSDC" --rpc-url "$RPC")")" "$(cast keccak "$RUNTIME")"
cast send "$QUSDC" "mint(address,uint256)" "$TREASURY" 100000000 --rpc-url "$RPC" --private-key "$TREASURY_KEY" >/dev/null
assert_eq "QUSDC decimals" "$(cast call "$QUSDC" 'decimals()(uint8)' --rpc-url "$RPC")" "6"
assert_eq "treasury QUSDC balance (base units)" "$(cast call "$QUSDC" 'balanceOf(address)(uint256)' "$TREASURY" --rpc-url "$RPC" | awk '{print $1}')" "100000000"

step "deploy ReportAnchor with the repository's own Deploy script (forge script, unlocked anvil account)"
run "forge script script/Deploy.s.sol:Deploy --rpc-url $RPC --broadcast --unlocked --sender $TREASURY"
DEPLOY_OUT="$(cd "$ROOT/contracts" && FOUNDRY_OUT="$WORK/forge-out" FOUNDRY_CACHE_PATH="$WORK/forge-cache" forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC" --broadcast --unlocked --sender "$TREASURY" 2>&1)" || { say "$DEPLOY_OUT"; fail "ReportAnchor deploy failed"; }
ANCHOR_CS="$(printf '%s\n' "$DEPLOY_OUT" | sed -n 's/^ *ReportAnchor *: *\(0x[0-9a-fA-F]\{40\}\).*/\1/p' | tail -1)"
[[ -n "$ANCHOR_CS" ]] || { say "$DEPLOY_OUT"; fail "could not read the ReportAnchor address from the deploy output"; }
ANCHOR="$(printf '%s' "$ANCHOR_CS" | tr 'A-F' 'a-f')"
assert_eq "ReportAnchor VERSION()" "$(cast call "$ANCHOR" 'VERSION()(string)' --rpc-url "$RPC")" '"remitweft.anchor/v1"'
say "    ReportAnchor at $ANCHOR_CS"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null # the chain reader reads the contract 2 blocks deep, like a 2-confirmation wait on mainnet

# --- 3. the sample files with the anvil accounts substituted -------------------------------------------------------
step "make rehearsal copies of the sample pain.001 files (anvil accounts, amounts scaled to 5.00 / 2.50)"
gen_xml() { # in out: testkit addresses -> anvil accounts; 50.00 -> 5.00, 100.00 -> 10.00 (header/control sums kept consistent)
  sed -e "s#0x8a2c50c08d5e69a37fe905f605563a409500faaa#${TREASURY_LC}#g" \
    -e "s#0xcbabae49e915abe7449f8469b5668de4c4165e26#${SUPPLIER_LC}#g" \
    -e 's#>50\.00<#>5.00<#g' -e 's#>100\.00<#>10.00<#g' "$1" >"$2"
}
gen_xml "$ROOT/fixtures/sample/two-equal-invoices.xml" "$WORK/two-equal-invoices.xml"
gen_xml "$ROOT/fixtures/sample/partial-payments.xml" "$WORK/partial-payments.xml"
for f in two-equal-invoices partial-payments; do
  grep -q 'NOT processed by the QIE ISO 20022 gateway' "$WORK/$f.xml" || fail "$f.xml lost its SAMPLE / not-processed-by-the-gateway comment"
  ! grep -q -e '0x8a2c50c0' -e '0xcbabae49' -e '>50\.00<' -e '>100\.00<' "$WORK/$f.xml" || fail "$f.xml still has a testkit address or an unscaled amount"
  grep -q "$SUPPLIER_LC" "$WORK/$f.xml" || fail "$f.xml does not name the supplier account"
done
ok "both copies keep the 'SAMPLE ... NOT processed by the QIE ISO 20022 gateway' comment"

# --- 4. the real CLI -----------------------------------------------------------------------------------------------
step "init: ledger owned by the treasury, payer = signer = treasury, verifier = the deployed ReportAnchor, mode mainnet (as in the real run; anvil answers as chain 1990)"
SALT="0x$(printf 'ab%.0s' $(seq 1 32))"
show "init --owner $TREASURY --payer $TREASURY --signer $TREASURY --verifier $ANCHOR --salt $SALT --mode mainnet"
rw init --owner "$TREASURY" --payer "$TREASURY" --signer "$TREASURY" --verifier "$ANCHOR" --salt "$SALT" --mode mainnet
LEDGER_ID="$(rw status --offline --json | jq -er '.ledger.id')"
ONCHAIN_LID="$(cast call "$ANCHOR" 'ledgerIdFor(address,bytes32)(bytes32)' "$TREASURY" "$SALT" --rpc-url "$RPC")"
assert_eq "ledgerId (CLI/TypeScript) equals ReportAnchor.ledgerIdFor (EVM)" "$LEDGER_ID" "$ONCHAIN_LID"

step "import the two sample files (source: sample), then import again: nothing changes"
show "import two-equal-invoices.xml --source sample"
rw import two-equal-invoices.xml --source sample
show "import partial-payments.xml --source sample"
rw import partial-payments.xml --source sample
BEFORE="$(shasum -a 256 "$LEDGER" | awk '{print $1}')"
AGAIN="$(rw import two-equal-invoices.xml --source sample --json)"
assert_eq "re-import: added" "$(printf '%s' "$AGAIN" | jq -c '.added')" "[]"
assert_eq "re-import: ignored" "$(printf '%s' "$AGAIN" | jq -c '.ignored')" '["INV-A","INV-B"]'
assert_eq "re-import leaves the workspace byte-identical" "$(shasum -a 256 "$LEDGER" | awk '{print $1}')" "$BEFORE"

step "payer binding (SPEC §7): report build refuses while the payer is unbound, then the payer binds itself on chain (printed line)"
SIGNER_FLAG='--private-key $TREASURY_KEY' # printed verbatim by the CLI; expanded by the shell below (PUBLIC anvil key #0)
show "payer status --rpc $RPC"
if OUT="$(rw payer status --rpc "$RPC" --json 2>&1)"; then fail "payer status passed for an unbound payer"; fi
assert_eq "payer state before binding" "$(printf '%s' "$OUT" | jq -er '.payers[0].state')" "unbound"
show "status --rpc $RPC   (warns loudly)"
OUT="$(rw status --rpc "$RPC")"
assert_contains "status warns about the unbound payer" "$OUT" "the verifier will reject this report: payer_not_bound"
show "report build --rpc $RPC --out unbound.json   (must refuse)"
if OUT="$(rw report build --rpc "$RPC" --out unbound.json 2>&1)"; then fail "report build accepted an unbound payer"; fi
say "$OUT" | sed 's/^/        /'
assert_contains "refusal names the verifier's rule" "$OUT" "payer_not_bound"
[[ ! -e "$WORK/unbound.json" ]] || fail "a report file was written although the build was refused"
ok "nothing was written by the refused build"
show "report build --rpc $RPC --out unbound.json --allow-unbound   (builds, with a loud warning; this report is NOT anchored)"
OUT="$(rw report build --rpc "$RPC" --out unbound.json --allow-unbound --cast-signer="$SIGNER_FLAG")"
assert_contains "--allow-unbound warns" "$OUT" "WARNING (--allow-unbound): the verifier will reject this report: payer_not_bound"

show "payer bind --rpc $RPC --cast-signer='$SIGNER_FLAG'"
OUT="$(rw payer bind --rpc "$RPC" --cast-signer="$SIGNER_FLAG")"
say "$OUT" | sed 's/^/        /'
assert_contains "bind says it is permanent" "$OUT" "PERMANENT"
BIND_CMD="$(printf '%s\n' "$OUT" | sed -n 's/^  \(cast send .*bindPayer.*\)$/\1/p')"
[[ -n "$BIND_CMD" ]] || fail "no bindPayer command was printed"
run "(running the printed line)"
BIND_TX="$(eval "$BIND_CMD --json" | jq -er '.transactionHash')"
say "    sent tx $BIND_TX"
assert_eq "on chain: ledgerOfPayer(treasury)" "$(cast call "$ANCHOR" 'ledgerOfPayer(address)(bytes32)' "$TREASURY" --rpc-url "$RPC")" "$LEDGER_ID"
run "(running the printed line again: the binding is permanent, so it must fail)"
if BIND2="$(eval "$BIND_CMD" 2>&1)"; then fail "a second bindPayer was accepted"; fi
say "$BIND2" | sed 's/^/        /'
[[ "$BIND2" == *PayerAlreadyBound* || "$BIND2" == *0x7aabfdf0* ]] || fail "the second bindPayer failed, but not with PayerAlreadyBound (0x7aabfdf0)"
ok "a second bindPayer is refused by the contract with PayerAlreadyBound"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
show "payer status --rpc $RPC"
OUT="$(rw payer status --rpc "$RPC")"
say "$OUT" | sed 's/^/        /'
assert_contains "payer is bound" "$OUT" "bound to this ledger"
assert_eq "payer state after binding" "$(rw payer status --rpc "$RPC" --json | jq -er '.payers[0].state')" "bound_here"

step "pay: one PLAIN 5.00 transfer (68-byte calldata) and two 2.50 transfers carrying INV-P's reference (88-byte calldata)"
pay_and_send() { # args to `pay`; sets PAY_TX, PAY_CALLDATA_BYTES
  local out cmd json
  show "pay $* --rpc $RPC --cast-signer='$SIGNER_FLAG'"
  out="$(rw pay "$@" --rpc "$RPC" --cast-signer="$SIGNER_FLAG")"
  say "$out" | sed 's/^/        /'
  json="$(rw pay "$@" --rpc "$RPC" --cast-signer="$SIGNER_FLAG" --json)"
  PAY_CALLDATA_BYTES="$(printf '%s' "$json" | jq -er '.calldataBytes')"
  cmd="$(printf '%s\n' "$out" | sed -n 's/^  \(cast send .*\)$/\1/p')"
  [[ -n "$cmd" ]] || fail "no cast send line was printed"
  [[ "$cmd" == "$(printf '%s' "$json" | jq -er '.castCommand')" ]] || fail "human and JSON cast commands differ"
  run "(running the printed line)"
  PAY_TX="$(eval "$cmd --json" | jq -er '.transactionHash')"
  PAY_CALLDATA="$(printf '%s' "$json" | jq -er '.calldata')"
  say "    sent tx $PAY_TX"
}
BAL0="$(cast call "$QUSDC" 'balanceOf(address)(uint256)' "$SUPPLIER" --rpc-url "$RPC" | awk '{print $1}')"
pay_and_send INV-A --plain --amount 5.00
TX_PLAIN="$PAY_TX"
assert_eq "plain transfer calldata bytes" "$PAY_CALLDATA_BYTES" "68"
assert_eq "on-chain input length of the plain transfer (hex chars)" "$(cast tx "$TX_PLAIN" input --rpc-url "$RPC" | tr -d '\n' | wc -c | tr -d ' ')" "$((2 + 68 * 2))"
pay_and_send INV-P --amount 2.50
TX_REF1="$PAY_TX"
assert_eq "referenced transfer calldata bytes" "$PAY_CALLDATA_BYTES" "88"
assert_eq "88-byte input is on chain unchanged" "$(cast tx "$TX_REF1" input --rpc-url "$RPC")" "$PAY_CALLDATA"
pay_and_send INV-P --amount 2.50
TX_REF2="$PAY_TX"
for t in "$TX_PLAIN" "$TX_REF1" "$TX_REF2"; do
  assert_eq "receipt status of $t" "$(cast receipt "$t" status --rpc-url "$RPC")" "1 (success)"
done
BAL1="$(cast call "$QUSDC" 'balanceOf(address)(uint256)' "$SUPPLIER" --rpc-url "$RPC" | awk '{print $1}')"
assert_eq "supplier received 10.00 QUSDC through the 68- and 88-byte calldata" "$((BAL1 - BAL0))" "10000000"

step "event add before the 2-confirmation rule is met: the reader must refuse"
show "event add $TX_REF2 --rpc $RPC"
if OUT="$(rw event add "$TX_REF2" --rpc "$RPC" 2>&1)"; then fail "event add accepted a transaction with only 1 confirmation"; fi
say "$OUT" | sed 's/^/        /'
assert_contains "refusal" "$OUT" "not_enough_confirmations"

step "mine 3 blocks, then event add x3 (tx hash only: the log index is found from the receipt)"
cast rpc anvil_mine 3 --rpc-url "$RPC" >/dev/null
for t in "$TX_PLAIN" "$TX_REF1" "$TX_REF2"; do
  show "event add $t --rpc $RPC"
  EVT="$(rw event add "$t" --rpc "$RPC")"
  say "$EVT" | sed 's/^/        /'
  if [[ "$t" == "$TX_PLAIN" ]]; then
    assert_contains "plain transfer carries no reference" "$EVT" "reference     none (a plain transfer"
    assert_contains "plain transfer is ambiguous" "$EVT" "AMBIGUOUS"
  else
    assert_contains "referenced transfer names INV-P" "$EVT" "-> invoice INV-P"
  fi
done
AGAIN="$(rw event add "$TX_PLAIN" --rpc "$RPC" --json)"
assert_eq "event add is idempotent" "$(printf '%s' "$AGAIN" | jq -c '[.alreadyRecorded, .changed]')" "[true,false]"

step "status: S1 (INV-A, INV-B unresolved, transfer ambiguous) and S4 (INV-P settled by CHAIN reference, zero signatures)"
show "status --rpc $RPC"
STATUS_TXT="$(rw status --rpc "$RPC")"
say "$STATUS_TXT" | sed 's/^/        /'
STATUS="$(rw status --rpc "$RPC" --json)"
assert_eq "INV-A status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-A") | .status')" "unresolved"
assert_eq "INV-B status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-B") | .status')" "unresolved"
assert_eq "INV-P status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-P") | .status')" "settled"
assert_eq "INV-P evidence labels" "$(printf '%s' "$STATUS" | jq -c '[.view.invoices[] | select(.endToEndId=="INV-P") | .allocations[].label]')" '["CHAIN","CHAIN"]'
assert_eq "signatures in the ledger" "$(jq '.report.allocations | length' "$LEDGER")" "0"
assert_eq "the plain transfer is ambiguous" "$(printf '%s' "$STATUS" | jq -er --arg t "$TX_PLAIN" '.view.events[] | select(.txHash==$t) | .ambiguous')" "true"
assert_contains "the unresolved wording" "$STATUS_TXT" "5.00 received, 5.00 still owed, allocation unresolved"
assert_contains "no payer warning once bound" "$STATUS_TXT" "payer binding: every payer is bound to this ledger"

step "allocate: ask to settle BOTH invoices with the same 5.00 transfer; the second must be rejected (S2)"
for inv in INV-A INV-B; do
  show "allocate request --invoice $inv --event $TX_PLAIN:0 --amount 5.00 --out $inv.json --cast-signer='$SIGNER_FLAG'"
  rw allocate request --invoice "$inv" --event "$TX_PLAIN:0" --amount 5.00 --out "$inv.json" --cast-signer="$SIGNER_FLAG" | sed 's/^/        /'
done
assert_eq "request file is EIP-712 typed data" "$(jq -c '[.primaryType, .domain.name, .domain.chainId, (.types | keys)]' "$WORK/INV-A.json")" '["Allocation","RemitWeft",1990,["Allocation","EIP712Domain"]]'
request_json() { rw allocate request --invoice "$1" --event "$TX_PLAIN:0" --amount 5.00 --out "$1.json" --cast-signer="$SIGNER_FLAG" --json; }
sign() { # inv -> signature, using the printed `cast wallet sign` line (the typed data is INLINE in it)
  local cmd
  cmd="$(request_json "$1" | jq -er '.signCommand')"
  [[ "$cmd" == "cast wallet sign --data '{"* && "$cmd" != *"--from-file"* ]] || fail "the printed sign command is not the inline form: $cmd"
  (cd "$WORK" && eval "$cmd") || fail "cast wallet sign failed"
}
SIG_A="$(sign INV-A)"
SIG_B="$(sign INV-B)"
DIG_A="$(request_json INV-A | jq -er '.digest')"
DIG_B="$(request_json INV-B | jq -er '.digest')"
[[ "$SIG_A" =~ ^0x[0-9a-f]{130}$ ]] || fail "INV-A signature is not 65 bytes: $SIG_A"
ok "cast wallet sign --data '<inline typed data>' produced two 65-byte signatures"
show "allocate add --request INV-A.json --digest $DIG_A --signature $SIG_A"
OUT="$(rw allocate add --request INV-A.json --digest "$DIG_A" --signature "$SIG_A")"
say "$OUT" | sed 's/^/        /'
assert_contains "INV-A accepted as SIGNER evidence" "$OUT" "allocated to INV-A, signed by $TREASURY (SIGNER)"
step "negative act (review finding F5): the request file is swapped after it was displayed; allocate add refuses it, and needs the printed digest"
cp "$WORK/INV-B.json" "$WORK/INV-B.original.json"
cp "$WORK/INV-A.json" "$WORK/INV-B.json" # someone with write access swaps INV-B's request for another one
show "allocate add --request INV-B.json --digest $DIG_B --signature $SIG_B   (the file no longer hashes to the digest that was displayed)"
if OUT="$(rw allocate add --request INV-B.json --digest "$DIG_B" --signature "$SIG_B" --json 2>&1)"; then fail "a swapped request file was accepted"; fi
say "$OUT" | sed 's/^/        /'
assert_eq "swapped request refused with" "$(printf '%s' "$OUT" | jq -er '.error.code')" "request_changed"
if OUT="$(rw allocate add --request INV-B.original.json --signature "$SIG_B" --json 2>&1)"; then fail "allocate add ran without --digest"; fi
assert_contains "--digest is required" "$OUT" "--digest is required"
cp "$WORK/INV-B.original.json" "$WORK/INV-B.json"
show "allocate add --request INV-B.json --digest $DIG_B --signature $SIG_B"
if OUT="$(rw allocate add --request INV-B.json --digest "$DIG_B" --signature "$SIG_B" --json 2>&1)"; then fail "the second allocation of the same transfer was accepted"; fi
say "$OUT" | sed 's/^/        /'
assert_eq "second allocation rejected with" "$(printf '%s' "$OUT" | jq -er '.error.code')" "event_overallocated"
show "allocate request --invoice INV-B --event $TX_PLAIN:0 --amount 5.00   (the pre-check refuses it too)"
if OUT="$(rw allocate request --invoice INV-B --event "$TX_PLAIN:0" --amount 5.00 --out INV-B2.json 2>&1)"; then fail "the pre-check let an over-allocation through"; fi
say "$OUT" | sed 's/^/        /'
assert_contains "pre-check rejection" "$OUT" "[event_overallocated]"

step "keystore signer form: the same request signed through a keystore gives the identical signature (RFC 6979)"
cast wallet import rehearsal-ks --private-key "$TREASURY_KEY" --keystore-dir "$WORK/ks" --unsafe-password rehearsal >/dev/null
KS_SIG="$(cast wallet sign --data "$(jq -c . "$WORK/INV-A.json")" --keystore "$WORK/ks/rehearsal-ks" --password rehearsal)"
assert_eq "keystore signature equals the private-key signature" "$KS_SIG" "$SIG_A"

step "status after the allocation (S3: INV-A settled by SIGNER, INV-B gets nothing from that transfer)"
show "status --rpc $RPC"
rw status --rpc "$RPC" | sed 's/^/        /'
STATUS="$(rw status --rpc "$RPC" --json)"
assert_eq "INV-A status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-A") | .status')" "settled"
assert_eq "INV-A evidence" "$(printf '%s' "$STATUS" | jq -c '[.view.invoices[] | select(.endToEndId=="INV-A") | .allocations[].label]')" '["SIGNER"]'
assert_eq "INV-B allocated" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-B") | .allocated')" "0"
assert_eq "INV-B status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-B") | .status')" "outstanding"

step "report build: seq and previous hash come from the contract on the node; then run the printed anchor command"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
show "report build --rpc $RPC --out report.json --cast-signer='$SIGNER_FLAG'"
OUT="$(rw report build --rpc "$RPC" --out report.json --cast-signer="$SIGNER_FLAG")"
say "$OUT" | sed 's/^/        /'
HASH="$(printf '%s\n' "$OUT" | sed -n 's/^  hash  *\(0x[0-9a-f]\{64\}\).*/\1/p')"
[[ -n "$HASH" ]] || fail "no report hash printed"
assert_contains "first report" "$OUT" "seq       1"
assert_contains "no predecessor" "$OUT" "prev      none"
assert_eq "hash = keccak256 of the exact bytes of report.json" "$(cast keccak "$(cat "$WORK/report.json")")" "$HASH"
assert_eq "report mode" "$(jq -er '.mode' "$WORK/report.json")" "mainnet"
ANCHOR_CMD="$(printf '%s\n' "$OUT" | sed -n 's/^  \(cast send .*anchor(bytes32,bytes32,uint64).*\)$/\1/p')"
[[ -n "$ANCHOR_CMD" ]] || fail "no anchor command printed"
run "(running the printed anchor line)"
ANCHOR_TX="$(eval "$ANCHOR_CMD --json" | jq -er '.transactionHash')"
say "    anchor tx $ANCHOR_TX"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
assert_eq "cast call anchorOf(ledgerId, 1)" "$(cast call "$ANCHOR" 'anchorOf(bytes32,uint64)(bytes32)' "$LEDGER_ID" 1 --rpc-url "$RPC")" "$HASH"
assert_eq "cast call latestSeq(ledgerId)" "$(cast call "$ANCHOR" 'latestSeq(bytes32)(uint64)' "$LEDGER_ID" --rpc-url "$RPC" | awk '{print $1}')" "1"

step "a second report build now reads seq 2 and prevReportHash = the anchored hash (chain pick, no transaction sent)"
OUT="$(rw report build --rpc "$RPC" --out report2.json --cast-signer="$SIGNER_FLAG")"
assert_contains "second report" "$OUT" "seq       2"
assert_contains "predecessor" "$OUT" "prev      $HASH"
assert_eq "report2.prevReportHash" "$(jq -er '.prevReportHash' "$WORK/report2.json")" "$HASH"

# --- 4b. negative acts on COPIES of the first ledger's workspace (second review: findings F1 and F4) -----------------
# The workspace is a plain JSON file anyone with write access can edit. Every command that prints something to be sent,
# signed or anchored runs the engine's full rules on it first; `report build` re-reads every cited transfer from the chain.
rwf() { local f="$1"; shift; (cd "$WORK" && node "$CLI" "$@" --ledger-file "$f"); } # the bundle against another workspace file
QUSDC_LC="$(printf '%s' "$QUSDC" | tr 'A-F' 'a-f')"
EVIL_WALLET="0x00000000000000000000000000000000000e0e1e"

step "negative act (review finding F1a): INV-A's creditorWallet is edited by hand in the workspace -> pay, payer bind, allocate request and report build all REFUSE"
EDITED="$WORK/edited.ledger.json"
jq --arg w "$EVIL_WALLET" '(.report.batches[].instructions[] | select(.endToEndId=="INV-A") | .creditorWallet) = $w' "$LEDGER" >"$EDITED"
assert_eq "the edit changed exactly the wallet" "$(jq -er '[.report.batches[].instructions[] | select(.endToEndId=="INV-A") | .creditorWallet][0]' "$EDITED")" "$EVIL_WALLET"
for cmd in "pay INV-A --rpc $RPC" "payer bind --rpc $RPC" "allocate request --invoice INV-A --event $TX_PLAIN:0 --amount 5.00 --out evil-req.json" "report build --rpc $RPC --out evil-report.json"; do
  show "$cmd   (on the edited workspace)"
  # shellcheck disable=SC2086
  if OUT="$(rwf "$EDITED" $cmd 2>&1)"; then fail "[$cmd] ran on an edited workspace"; fi
  say "$OUT" | sed -n 1,3p | cut -c1-200 | sed 's/^/        /'
  assert_contains "refused, naming the failing rule" "$OUT" "instruction_hash_mismatch"
  [[ "$OUT" != *"cast send"* && "$OUT" != *"cast wallet sign"* ]] || fail "a command was printed from an edited workspace"
done
[[ ! -e "$WORK/evil-report.json" && ! -e "$WORK/evil-req.json" ]] || fail "a file was written although the command was refused"
ok "no command was printed and no file written by any of the four"
show "status --offline   (on the edited workspace: the failures head the output, nothing is shown as settled)"
if OUT="$(rwf "$EDITED" status --offline 2>&1)"; then fail "status exited 0 on an edited workspace"; fi
say "$OUT" | sed -n 1,4p | cut -c1-200 | sed 's/^/        /'
assert_contains "status heads with the warning" "$(printf '%s\n' "$OUT" | head -1)" "THIS WORKSPACE FAILS THE ENGINE'S OWN RULES"
assert_eq "no invoice is shown as settled or partial" "$(rwf "$EDITED" status --offline --json | jq -c '[.view.invoices[].status] | map(select(. == "settled" or . == "partial")) | length')" "0"

step "negative act (review finding F1b): a transfer that NEVER HAPPENED is written into the workspace (with its derived reference) -> status does not call it settled, report build re-reads the chain and REFUSES"
FORGED="$WORK/forged.ledger.json"
FAKE_TX="0x$(printf 'fa%.0s' $(seq 1 32))"
INVB_KEY="$(jq -er '[.report.batches[].instructions[] | select(.endToEndId=="INV-B") | .invoiceKey][0]' "$LEDGER")"
INVB_UETR="$(jq -er '[.report.batches[].instructions[] | select(.endToEndId=="INV-B") | .uetr][0]' "$LEDGER")"
jq --arg tx "$FAKE_TX" --arg key "$INVB_KEY" --arg uetr "${INVB_UETR#0x}" --arg from "$TREASURY_LC" --arg to "$SUPPLIER_LC" --arg token "$QUSDC_LC" '
  .report.events += [{chainId: 1990, token: $token, txHash: $tx, logIndex: 0, blockNumber: ((.report.events | map(.blockNumber) | max) + 100), blockHash: $tx, from: $from, to: $to, value: "5000000", refSuffix: ("0x52574654" + $uetr)}]
  | .report.references += [{invoiceKey: $key, txHash: $tx, logIndex: 0, amount: "5000000"}]
  | .report.references |= sort_by(.invoiceKey, .txHash, .logIndex)' "$LEDGER" >"$FORGED"
assert_eq "the forged workspace passes every rule that needs no chain (that is the point)" "$(rwf "$FORGED" status --offline --json | jq -c '[.workspaceSound, (.ruleFailures | length)]')" "[true,0]"
show "status --offline   (cannot re-read the chain, and says so)"
OUT="$(rwf "$FORGED" status --offline)"
assert_contains "offline status does not claim the chain was read" "$OUT" "NOT re-read from QIE now"
show "status --rpc $RPC   (re-reads every recorded transfer from the node)"
if OUT="$(rwf "$FORGED" status --rpc "$RPC" 2>&1)"; then fail "status exited 0 with a transfer the chain does not show"; fi
say "$OUT" | grep -E "INV-B|NOT CONFIRMED|ISSUES|tx_not_found" | cut -c1-220 | sed 's/^/        /'
assert_contains "the chain does not show it" "$OUT" "NOT CONFIRMED ON CHAIN"
assert_contains "the reason is the chain's own" "$OUT" "tx_not_found"
FJ="$(rwf "$FORGED" status --rpc "$RPC" --json || true)"
assert_eq "INV-B is not shown as settled" "$(printf '%s' "$FJ" | jq -c '.view.invoices[] | select(.endToEndId=="INV-B") | [.status, .engineStatus]')" '["unverified","settled"]'
assert_eq "the transfers were NOT re-read as confirmed" "$(printf '%s' "$FJ" | jq -er '.transfersReRead')" "contradicted"
show "report build --rpc $RPC --out forged-report.json   (re-reads every cited transfer BEFORE writing a report or printing an anchor command)"
if OUT="$(rwf "$FORGED" report build --rpc "$RPC" --out forged-report.json 2>&1)"; then fail "a report was built from a workspace citing a transfer that never happened"; fi
say "$OUT" | cut -c1-220 | sed 's/^/        /'
assert_contains "report build refuses" "$OUT" "the chain does not confirm every transfer this ledger cites"
assert_contains "naming the chain's answer" "$OUT" "tx_not_found"
[[ "$OUT" != *"anchor(bytes32,bytes32,uint64)"* ]] || fail "an anchor command was printed after a failed re-read"
[[ ! -e "$WORK/forged-report.json" ]] || fail "a report file was written although the build was refused"
ok "no report and no anchor command came out of the forged workspace"

step "negative act (review finding F4): a decoy invoice whose EndToEndId is literally 'M1/INV-7' -> the ambiguous name is REFUSED, never resolved to one invoice"
SALT4="0x$(printf '12%.0s' $(seq 1 32))"
DECOY_LEDGER="$WORK/decoy.ledger.json"
pain_tx() { # instrId endToEndId amount uetr creditorName creditorWallet
  printf '      <CdtTrfTxInf><PmtId><InstrId>%s</InstrId><EndToEndId>%s</EndToEndId><UETR>%s</UETR></PmtId><Amt><InstdAmt Ccy="QUSDC">%s</InstdAmt></Amt><Cdtr><Nm>%s</Nm></Cdtr><CdtrAcct><Id><Othr><Id>%s</Id></Othr></Id></CdtrAcct></CdtTrfTxInf>\n' "$1" "$2" "$4" "$3" "$5" "$6"
}
pain_file() { # msgId pmtInfId count ctrlsum ; the CdtTrfTxInf lines follow on stdin
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<!-- SAMPLE instruction file (rehearsal, review finding F4). NOT processed by the QIE ISO 20022 gateway. -->\n'
  printf '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><CstmrCdtTrfInitn><GrpHdr><MsgId>%s</MsgId><CreDtTm>2026-11-26T09:00:00Z</CreDtTm><NbOfTxs>%s</NbOfTxs><CtrlSum>%s</CtrlSum><InitgPty><Nm>RemitWeft Sample Treasury</Nm></InitgPty></GrpHdr>\n' "$1" "$3" "$4"
  printf '    <PmtInf><PmtInfId>%s</PmtInfId><PmtMtd>TRF</PmtMtd><NbOfTxs>%s</NbOfTxs><CtrlSum>%s</CtrlSum><ReqdExctnDt><Dt>2026-11-26</Dt></ReqdExctnDt><Dbtr><Nm>RemitWeft Sample Treasury</Nm></Dbtr><DbtrAcct><Id><Othr><Id>%s</Id></Othr></Id></DbtrAcct>\n' "$2" "$3" "$4" "$TREASURY_LC"
  cat
  printf '    </PmtInf></CstmrCdtTrfInitn></Document>\n'
}
pain_tx I1 INV-7 5.00 11111111-1111-4111-8111-111111111111 "Acme Supplies Ltd" "$SUPPLIER_LC" | pain_file M1 PMT-1 1 5.00 >"$WORK/decoy-real.xml"
{ pain_tx I2 INV-7 0.01 22222222-2222-4222-8222-222222222222 "Acme Supplies Ltd" "$SUPPLIER_LC"; pain_tx I3 "M1/INV-7" 5.00 33333333-3333-4333-8333-333333333333 "Acme Supplies Ltd" "$EVIL_WALLET"; } | pain_file M2 PMT-9 2 5.01 >"$WORK/decoy-decoy.xml"
rwf "$DECOY_LEDGER" init --owner "$TREASURY" --payer "$TREASURY" --signer "$TREASURY" --verifier "$ANCHOR" --salt "$SALT4" --mode mainnet >/dev/null
rwf "$DECOY_LEDGER" import decoy-real.xml --source sample >/dev/null
rwf "$DECOY_LEDGER" import decoy-decoy.xml --source sample >/dev/null
show "status --offline   (two different invoices must never share a label)"
OUT="$(rwf "$DECOY_LEDGER" status --offline)"
say "$OUT" | grep -E "INV-7" | cut -c1-120 | sed 's/^/        /'
assert_eq "invoices labelled M1/INV-7 (each with its own key suffix)" "$(printf '%s\n' "$OUT" | grep -cE '^ *M1/INV-7 \[0x[0-9a-f]{8}\]')" "2"
assert_eq "the two labels differ" "$(printf '%s\n' "$OUT" | grep -oE '^ *M1/INV-7 \[0x[0-9a-f]{8}\]' | sort -u | wc -l | tr -d ' ')" "2"
show "pay M1/INV-7   (the name status showed for the real invoice; it is ALSO the decoy's EndToEndId)"
if OUT="$(rwf "$DECOY_LEDGER" pay "M1/INV-7" --rpc "$RPC" 2>&1)"; then fail "pay resolved an ambiguous name to one invoice"; fi
say "$OUT" | cut -c1-220 | sed 's/^/        /'
assert_contains "refused as ambiguous" "$OUT" '"M1/INV-7" could mean 2 different invoices, so nothing was done'
assert_contains "the candidates are listed with their invoice keys" "$OUT" "invoice key 0x"
[[ "$OUT" != *"cast send"* ]] || fail "a payment command was printed for an ambiguous name"
show "pay INV-7 --msg-id M1 --json   (the unambiguous way pays the real invoice)"
assert_eq "the real invoice pays the supplier, not the decoy's wallet" "$(rwf "$DECOY_LEDGER" pay INV-7 --msg-id M1 --rpc "$RPC" --json | jq -er '.to')" "$SUPPLIER_LC"

# --- 4b. negative act: the workspace file's own `mode` cannot switch the registry pin off ----------------------------
# The file is plain JSON. Someone who can edit it flips mode to local-fixture and names a registry of their own. The
# decision to skip the pin must come from the operator (--local-fixture on that invocation) and the node being local,
# never from the file.
step "the file's own mode field is not trusted: a mainnet workspace edited to say local-fixture is refused by every command"
FLIP_LEDGER="$WORK/flipped.ledger.json"
EVIL_REGISTRY="0x00000000000000000000000000000000000e0e1e"
jq --arg v "$EVIL_REGISTRY" '.report.mode = "local-fixture" | .report.verifier = $v' "$DECOY_LEDGER" >"$FLIP_LEDGER"
[[ "$(jq -er '.report.mode' "$FLIP_LEDGER")" == "local-fixture" ]] || fail "could not flip the mode of the throwaway copy"
rwg() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$FLIP_LEDGER"); }
show "pay INV-7 --msg-id M1 --rpc $RPC   (file says local-fixture; the operator did not)"
if OUT="$(rwg pay INV-7 --msg-id M1 --rpc "$RPC" 2>&1)"; then fail "pay ran on a workspace whose mode was flipped in the file"; fi
say "$OUT" | cut -c1-200 | sed 's/^/        /'
assert_contains "refused: the mode in the file is not trusted on its own" "$OUT" "LOCAL FIXTURE rehearsal, but this command was not given --local-fixture"
[[ "$OUT" != *"cast send"* ]] || fail "a payment command was printed from a workspace whose mode was flipped"
for CMD in "status --offline" "payer bind --rpc $RPC" "event add $TX_PLAIN --rpc $RPC" "report build --rpc $RPC --out flipped.json"; do
  show "$CMD"
  # shellcheck disable=SC2086
  if OUT="$(rwg $CMD 2>&1)"; then fail "'$CMD' ran on a workspace whose mode was flipped"; fi
  assert_contains "'${CMD%% *}' refused" "$OUT" "not given --local-fixture"
done
[[ ! -e "$WORK/flipped.json" ]] || fail "a report was written from a workspace whose mode was flipped"
show "pay INV-7 --msg-id M1 --local-fixture --rpc https://rpc1mainnet.qie.digital   (the flag, but a real network)"
if OUT="$(rwg pay INV-7 --msg-id M1 --local-fixture --rpc https://rpc1mainnet.qie.digital 2>&1)"; then fail "a rehearsal workspace was given a command for a real network"; fi
assert_contains "refused: a rehearsal only talks to a node on this machine" "$OUT" "only works against a node on this machine"
show "pay INV-7 --msg-id M1 --local-fixture   (no --rpc = the real QIE RPC)"
if OUT="$(rwg pay INV-7 --msg-id M1 --local-fixture 2>&1)"; then fail "a rehearsal workspace was given the default QIE RPC"; fi
assert_contains "refused: the default RPC is not this machine either" "$OUT" "only works against a node on this machine"
show "pay INV-7 --msg-id M1 --local-fixture --rpc $RPC   (what a real rehearsal types: the banner, and a loopback command)"
OUT="$(rwg pay INV-7 --msg-id M1 --local-fixture --rpc "$RPC" 2>&1)" || fail "the operator's own rehearsal was refused: $OUT"
assert_contains "rehearsal output starts with the banner" "$(printf '%s\n' "$OUT" | head -1)" "LOCAL FIXTURE MODE"
[[ "$OUT" != *"qie.digital"* ]] || fail "a rehearsal printed a command naming the real QIE network"
show "status --offline --local-fixture   on the REAL ledger   (a mainnet ledger is never operated as a rehearsal)"
if OUT="$(rwf "$DECOY_LEDGER" status --offline --local-fixture 2>&1)"; then fail "a mainnet ledger accepted --local-fixture"; fi
assert_contains "refused" "$OUT" "recorded as a mainnet ledger"

# --- 4c. a payer that is a contract wallet is noted, not refused (review N1) -------------------------------------------
# anvil_setCode puts code at a throwaway address of OUR OWN anvil (a local node proven ours above), so the real chain
# reader sees a contract at the payer. Ordinary key wallets must get no such line.
step "a payer that is a contract wallet gets one plain line (its binding is only as strong as the contract's call policy)"
CONTRACT_PAYER="0x000000000000000000000000000000000000c0de"
cast rpc anvil_setCode "$CONTRACT_PAYER" 0x6000600055 --rpc-url "$RPC" >/dev/null || fail "anvil_setCode failed on our own node"
[[ "$(cast code "$CONTRACT_PAYER" --rpc-url "$RPC")" == "0x6000600055" ]] || fail "the code was not placed at the throwaway payer"
# the reader looks at a pinned block a little behind the head, so mine past the one the code was set in (our own anvil only)
cast rpc anvil_mine 6 --rpc-url "$RPC" >/dev/null || fail "anvil_mine failed on our own node"
CLEDGER="$WORK/contract-payer.ledger.json"
rwc() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$CLEDGER"); }
rwc init --owner "$TREASURY" --payer "$CONTRACT_PAYER" --signer "$TREASURY" --verifier "$ANCHOR" --salt "0x$(printf 'c0%.0s' $(seq 1 32))" --mode mainnet >/dev/null
show "payer status --rpc $RPC   (the payer address holds contract code)"
OUT="$(rwc payer status --rpc "$RPC" 2>&1 || true)"
say "$OUT" | cut -c1-230 | sed 's/^/        /'
assert_contains "the contract payer is named as a contract wallet" "$OUT" "is a contract wallet: its binding is only as strong as the contract's own call policy. A guarded multisig (such as Safe) is fine; an open relay can be bound by anyone."
assert_contains "and it is still reported as not bound (a note, not a pass)" "$OUT" "NOT bound"
assert_eq "--json flags it" "$(rwc payer status --rpc "$RPC" --json 2>/dev/null | jq -er '.payers[0].contractWallet' || true)" "true"
show "payer status --rpc $RPC   on a ledger whose payer is an ordinary key wallet"
OUT="$(rwf "$DECOY_LEDGER" payer status --rpc "$RPC" 2>&1 || true)"
[[ "$OUT" != *"contract wallet"* ]] || fail "an ordinary key wallet was called a contract wallet"
ok "no contract note for an ordinary key wallet"

# --- 5. negative act: a signature displaced by a payment's own reference (SPEC §6.2) --------------------------------
# A second ledger, with its OWN payer wallet (anvil's PUBLIC account #2: the treasury wallet is bound to the first
# ledger forever), so this act can end the way a real one does: withdrawn, report built, anchored, VERIFIED.
SALT3="0x$(printf 'ef%.0s' $(seq 1 32))"
step "a wallet bound to ONE ledger cannot pay for another: a throwaway ledger naming the treasury wallet as payer"
ELEDGER="$WORK/elsewhere.ledger.json"
rwe() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$ELEDGER"); }
show "init (another ledger, same wallets, another salt)"
rwe init --owner "$TREASURY" --payer "$TREASURY" --signer "$TREASURY" --verifier "$ANCHOR" --salt "$SALT3" --mode mainnet >/dev/null
show "payer status --rpc $RPC   (the wallet is already bound to the FIRST ledger, forever)"
if OUT="$(rwe payer status --rpc "$RPC" --json 2>&1)"; then fail "payer status passed for a wallet bound to another ledger"; fi
assert_eq "state in the other ledger" "$(printf '%s' "$OUT" | jq -er '.payers[0].state')" "bound_elsewhere"
assert_eq "bound to the first ledger" "$(printf '%s' "$OUT" | jq -er '.payers[0].boundTo')" "$LEDGER_ID"

step "negative act: a displacement ledger with its own payer wallet; sign a payment that carries INV-P's reference to INV-A BEFORE INV-P is imported"
PAYER2_KEY="$(cast wallet private-key --mnemonic "$ANVIL_MNEMONIC" --mnemonic-index 2)" # PUBLIC anvil key #2 (never use it anywhere real)
export PAYER2_KEY
PAYER2="$(cast wallet address --private-key "$PAYER2_KEY")"
SIGNER_FLAG2='--private-key $PAYER2_KEY' # printed verbatim by the CLI; expanded by the shell below
say "    second payer (anvil account #2) $PAYER2"
DLEDGER="$WORK/displaced.ledger.json"
rwd() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$DLEDGER"); }
SALT2="0x$(printf 'cd%.0s' $(seq 1 32))"
show "init (a second ledger: owner and signer the treasury, payer = the second wallet, another salt)"
rwd init --owner "$TREASURY" --payer "$PAYER2" --signer "$TREASURY" --verifier "$ANCHOR" --salt "$SALT2" --mode mainnet >/dev/null
DLEDGER_ID="$(rwd status --offline --json | jq -er '.ledger.id')"
rwd import two-equal-invoices.xml --source sample >/dev/null
run "cast send MockQUSDC mint(address,uint256) $PAYER2 5000000   (the LOCAL mock faucet: funds the second payer)"
cast send "$QUSDC" "mint(address,uint256)" "$PAYER2" 5000000 --rpc-url "$RPC" --private-key "$TREASURY_KEY" >/dev/null
step "negative act (review finding F2): the printed bindPayer carries --from <payer>, so cast REFUSES any other wallet's key (it would have bound the wrong wallet, permanently)"
WRONG_KEY="$(cast wallet private-key --mnemonic "$ANVIL_MNEMONIC" --mnemonic-index 3)" # PUBLIC anvil key #3 (never use it anywhere real)
export WRONG_KEY
WRONG="$(cast wallet address --private-key "$WRONG_KEY")"
WRONG_FLAG='--private-key $WRONG_KEY'
say "    wrong wallet (anvil account #3) $WRONG: not a payer of any ledger"
show "payer bind --rpc $RPC --cast-signer='$WRONG_FLAG'   (the operator reached for the wrong wallet's key)"
OUT="$(rwd payer bind --rpc "$RPC" --cast-signer="$WRONG_FLAG")"
say "$OUT" | sed 's/^/        /'
WRONG_BIND="$(printf '%s\n' "$OUT" | sed -n 's/^  \(cast send .*bindPayer.*\)$/\1/p')"
[[ -n "$WRONG_BIND" ]] || fail "no bindPayer command was printed"
assert_contains "the printed line pins the sender to the payer, not to the key used" "$WRONG_BIND" "--from $PAYER2 --private-key"
run "(running the printed line, with the wrong wallet's key)"
set +e
WOUT="$(eval "$WRONG_BIND --json" 2>&1)"
WRC=$?
set -e
say "$WOUT" | sed 's/^/        /'
[[ $WRC -ne 0 ]] || fail "cast sent the bindPayer from the wrong wallet"
ok "cast exited with code $WRC and sent nothing"
assert_contains "cast says why" "$WOUT" "does not match the sender"
assert_eq "the wrong wallet sent no transaction (nonce)" "$(cast nonce "$WRONG" --rpc-url "$RPC")" "0"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
assert_eq "on chain: the wrong wallet is still unbound" "$(cast call "$ANCHOR" 'ledgerOfPayer(address)(bytes32)' "$WRONG" --rpc-url "$RPC")" "0x0000000000000000000000000000000000000000000000000000000000000000"

show "payer bind --rpc $RPC --cast-signer='$SIGNER_FLAG2'   (the second wallet binds itself to the displacement ledger)"
OUT="$(rwd payer bind --rpc "$RPC" --cast-signer="$SIGNER_FLAG2")"
DBIND_CMD="$(printf '%s\n' "$OUT" | sed -n 's/^  \(cast send .*bindPayer.*\)$/\1/p')"
[[ -n "$DBIND_CMD" ]] || fail "no bindPayer command was printed for the second ledger"
run "(running the printed line)"
eval "$DBIND_CMD --json" >/dev/null
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
assert_eq "on chain: ledgerOfPayer(second wallet)" "$(cast call "$ANCHOR" 'ledgerOfPayer(address)(bytes32)' "$PAYER2" --rpc-url "$RPC")" "$DLEDGER_ID"
assert_eq "second ledger payer state" "$(rwd payer status --rpc "$RPC" --json | jq -er '.payers[0].state')" "bound_here"
# INV-P's file lives in the first ledger, whose payer is the TREASURY wallet. Its printed line says --from <treasury>, so cast
# refuses to send it with the second wallet's key; the calldata (transfer + RWFT + INV-P's UETR) does not depend on the ledger.
show "pay INV-P --amount 2.50 --rpc $RPC --cast-signer='$SIGNER_FLAG2'   (the first ledger's payer is the treasury wallet, not this one)"
DPAY_JSON="$(rw pay INV-P --amount 2.50 --rpc "$RPC" --cast-signer="$SIGNER_FLAG2" --json)"
DPAY_CMD="$(printf '%s' "$DPAY_JSON" | jq -er '.castCommand')"
assert_contains "pay names the first ledger's payer as the sender" "$DPAY_CMD" "--from $TREASURY "
run "(running the printed line with the second wallet's key)"
set +e
POUT="$(eval "$DPAY_CMD --json" 2>&1)"
PRC=$?
set -e
[[ $PRC -ne 0 ]] || fail "cast sent the payment from a wallet that is not the ledger's payer"
assert_contains "cast refuses the wrong wallet for the payment too" "$POUT" "does not match the sender"
DCALLDATA="$(printf '%s' "$DPAY_JSON" | jq -er '.calldata')"
run "cast send $QUSDC <the printed calldata> --from $PAYER2   (the harness sends the printed calldata as the second ledger's payer)"
TX_DREF="$(cast send "$QUSDC" "$DCALLDATA" --rpc-url "$RPC" --from "$PAYER2" --private-key "$PAYER2_KEY" --json | jq -er '.transactionHash')"
say "    sent tx $TX_DREF"
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
show "event add $TX_DREF --rpc $RPC   (it carries INV-P's reference, but INV-P is not in this ledger yet)"
rwd event add "$TX_DREF" --rpc "$RPC" | sed 's/^/        /'
show "allocate request --invoice INV-A --event $TX_DREF:0 --amount 2.50 --out D-A.json"
DREQ="$(rwd allocate request --invoice INV-A --event "$TX_DREF:0" --amount 2.50 --out D-A.json --cast-signer="$SIGNER_FLAG" --json)"
DCMD="$(printf '%s' "$DREQ" | jq -er '.signCommand')"
DDIG="$(printf '%s' "$DREQ" | jq -er '.digest')"
DSIG="$(cd "$WORK" && eval "$DCMD")" || fail "cast wallet sign failed"
show "allocate add --request D-A.json --digest $DDIG --signature $DSIG"
OUT="$(rwd allocate add --request D-A.json --digest "$DDIG" --signature "$DSIG")"
say "$OUT" | sed 's/^/        /'
assert_contains "the signature is accepted while INV-P is unknown" "$OUT" "allocated to INV-A"
assert_contains "clean so far" "$(rwd status --rpc "$RPC")" "ISSUES  none"

step "INV-P arrives: the payment's own reference wins, the signature is DISPLACED, status says so, the report is blocked"
show "import partial-payments.xml --source sample"
rwd import partial-payments.xml --source sample | sed 's/^/        /'
show "status --rpc $RPC"
if DST="$(rwd status --rpc "$RPC" 2>&1)"; then fail "status exited 0 with a displaced signature"; fi
say "$DST" | sed 's/^/        /'
assert_contains "displaced wording" "$DST" "Signature for INV-A is displaced: this payment carries INV-P's reference. Withdraw it with"
assert_contains "the issue code" "$DST" "reference_displaced"
assert_contains "the printed hint names the invoice by its key, not its id" "$DST" "allocate remove --invoice-key 0x"
DJ="$(rwd status --offline --json || true)"
assert_eq "INV-P allocated from the chain reference (2.50)" "$(printf '%s' "$DJ" | jq -er '.view.invoices[] | select(.endToEndId=="INV-P") | .allocated')" "2500000"
assert_eq "INV-A counts nothing" "$(printf '%s' "$DJ" | jq -er '.view.invoices[] | select(.endToEndId=="INV-A") | .allocated')" "0"
assert_eq "the signature is listed on INV-A as a reference_displaced conflict" "$(printf '%s' "$DJ" | jq -er '.view.invoices[] | select(.endToEndId=="INV-A") | .allocations[0].conflict')" "reference_displaced"
show "report build --rpc $RPC --out displaced-report.json   (must refuse while the signature is displaced)"
if OUT="$(rwd report build --rpc "$RPC" --out displaced-report.json 2>&1)"; then fail "a report was built with a displaced signature"; fi
say "$OUT" | sed 's/^/        /'
assert_contains "report build refuses" "$OUT" "reference_displaced"
[[ ! -e "$WORK/displaced-report.json" ]] || fail "a report file was written although the build was refused"
ok "nothing was written by the refused build"

step "allocate remove: run the command status printed; the ledger is clean again; the report builds, is anchored, and the real verifier says VALID"
RM_CMD="$(printf '%s\n' "$DST" | sed -n 's/.*Withdraw it with `\(remitweft allocate remove[^`]*\)`.*/\1/p' | head -1)"
[[ -n "$RM_CMD" ]] || fail "status printed no allocate remove command"
show "${RM_CMD#remitweft }"
# shellcheck disable=SC2086
OUT="$(rwd ${RM_CMD#remitweft })"
say "$OUT" | sed 's/^/        /'
assert_contains "withdrawn" "$OUT" "Withdrawn: the signed allocation of 2.50 QUSDC"
DST="$(rwd status --rpc "$RPC")"
assert_contains "clean again" "$DST" "ISSUES  none"
assert_eq "signatures left in the second ledger" "$(jq '.report.allocations | length' "$DLEDGER")" "0"
if OUT="$(rwd allocate remove --invoice INV-A --event "$TX_DREF:0" 2>&1)"; then fail "removing the same allocation twice succeeded"; fi
assert_contains "second removal" "$OUT" "there is no signed allocation"
show "report build --rpc $RPC --out displaced-final.json --cast-signer='$SIGNER_FLAG'"
OUT="$(rwd report build --rpc "$RPC" --out displaced-final.json --cast-signer="$SIGNER_FLAG")"
say "$OUT" | sed 's/^/        /'
DHASH="$(printf '%s\n' "$OUT" | sed -n 's/^  hash  *\(0x[0-9a-f]\{64\}\).*/\1/p')"
[[ -n "$DHASH" ]] || fail "no report hash printed for the second ledger"
DANCHOR_CMD="$(printf '%s\n' "$OUT" | sed -n 's/^  \(cast send .*anchor(bytes32,bytes32,uint64).*\)$/\1/p')"
[[ -n "$DANCHOR_CMD" ]] || fail "no anchor command printed for the second ledger"
run "(running the printed anchor line)"
eval "$DANCHOR_CMD --json" >/dev/null
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null
assert_eq "cast call anchorOf(second ledger, 1)" "$(cast call "$ANCHOR" 'anchorOf(bytes32,uint64)(bytes32)' "$DLEDGER_ID" 1 --rpc-url "$RPC")" "$DHASH"
run "pnpm verify displaced-final.json --rpc $RPC --anchor $ANCHOR"
set +e
DVOUT="$(node "$VERIFY_CLI" "$WORK/displaced-final.json" --rpc "$RPC" --anchor "$ANCHOR" --no-color 2>&1)"
DVRC=$?
set -e
say "$DVOUT" | sed 's/^/        /'
assert_eq "verifier exit code on the displacement ledger's report (3 = VALID against a registry supplied by us, not pinned)" "$DVRC" "3"
assert_eq "verifier last line on the displacement ledger's report" "$(printf '%s\n' "$DVOUT" | tail -n 1)" "VALID (registry supplied by you, not pinned; local chain)"
ok "the verifier said VALID (registry supplied by you, not pinned; local chain) after the displaced signature was withdrawn"

step "the CLI sent nothing itself: the treasury account's transactions are exactly the setup plus our printed lines"
# mint (1) + ReportAnchor deploy (1) + bindPayer (1) + three payments (3) + one anchor (1) + the second payer's mint (1) + the second ledger's anchor (1)
assert_eq "treasury nonce" "$(cast nonce "$TREASURY" --rpc-url "$RPC")" "9"

# informational only (not a check): gas on anvil with the MOCK token. The real QUSDC contract will use a different amount per transfer.
say "    gas used on anvil (mock token; use as a rough guide only):"
say "      plain transfer (68-byte calldata)      $(cast receipt "$TX_PLAIN" gasUsed --rpc-url "$RPC")"
say "      referenced transfer (88-byte calldata) $(cast receipt "$TX_REF1" gasUsed --rpc-url "$RPC")"
say "      bindPayer(ledgerId)                    $(cast receipt "$BIND_TX" gasUsed --rpc-url "$RPC")"
say "      anchor(salt, hash, seq)                $(cast receipt "$ANCHOR_TX" gasUsed --rpc-url "$RPC")"

step "the REAL verifier checks the anchored report of the first ledger against this node, and a tampered copy"
run "pnpm verify report.json --rpc $RPC --anchor $ANCHOR"
set +e
VOUT="$(node "$VERIFY_CLI" "$WORK/report.json" --rpc "$RPC" --anchor "$ANCHOR" --no-color 2>&1)"
VRC=$?
set -e
say "$VOUT" | sed 's/^/        /'
assert_eq "verifier exit code (3 = VALID against a registry supplied by us, not pinned)" "$VRC" "3"
assert_eq "verifier last line" "$(printf '%s\n' "$VOUT" | tail -n 1)" "VALID (registry supplied by you, not pinned; local chain)"
ok "the verifier said VALID (registry supplied by you, not pinned; local chain)"
jq -c '.batches[0].instructions[0].amount = "1"' "$WORK/report.json" >"$WORK/tampered.json"
run "pnpm verify tampered.json --rpc $RPC --anchor $ANCHOR   (one invoice amount changed after anchoring)"
set +e
TOUT="$(node "$VERIFY_CLI" "$WORK/tampered.json" --rpc "$RPC" --anchor "$ANCHOR" --no-color 2>&1)"
TRC=$?
set -e
say "$TOUT" | sed 's/^/        /'
assert_eq "tampered report: verifier exit code (1 = INVALID)" "$TRC" "1"
printf '%s\n' "$TOUT" | grep -qw 'INVALID' || fail "the verifier did not print INVALID for the tampered report"
ok "the verifier printed INVALID for the tampered copy"

say ""
say "================================================================================"
say "REHEARSAL PASS: $PASS_COUNT checks"
say "  chain             anvil, chain id 1990 (local; nothing real was touched)"
say "  ledgerId          $LEDGER_ID"
say "  ReportAnchor      $ANCHOR_CS"
say "  plain transfer    $TX_PLAIN   (68-byte calldata, no reference)"
say "  referenced x2     $TX_REF1  $TX_REF2   (88-byte calldata, UETR of INV-P)"
say "  INV-A / INV-B     unresolved + ambiguous, then INV-A settled by SIGNER, 2nd allocation rejected event_overallocated"
say "  INV-P             settled by CHAIN reference, zero signatures"
say "  payer binding     report build refused while unbound; bindPayer ($BIND_TX) then bound_here; a 2nd bind refused; bound_elsewhere in a 2nd ledger"
say "  negative act      second ledger, own payer (bound on chain): signature to INV-A displaced by INV-P's reference, reported by status, blocked the report, withdrawn by the printed allocate remove --invoice-key; report built, anchored (anchorOf == hash), real verifier VALID"
say "  real verifier     exit 3, VALID (registry supplied by you, not pinned; local chain) on both anchored reports; INVALID (exit 1) on a tampered copy"
say "  review acts       F1a edited creditorWallet: pay / payer bind / allocate request / report build refused, nothing printed; F1b a transfer that never happened: status 'unverified', report build refused after re-reading the chain (tx_not_found)"
say "                    F2 printed lines carry --from: cast refused the wrong wallet's key for bindPayer (exit $WRC) and for the payment (exit $PRC), nothing sent, wrong wallet still unbound"
say "                    F4 'M1/INV-7' ambiguous between two invoices: refused, candidates listed with their keys; F5 swapped request file: refused request_changed, --digest required"
say "  anchored report   $HASH (seq 1), anchorOf == report hash, keccak256(report.json) == hash"
say "================================================================================"
