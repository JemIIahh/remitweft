#!/usr/bin/env bash
# RemitWeft zero-funds rehearsal: the whole treasury flow on a LOCAL anvil node, driven through the REAL CLI.
#
#   scripts/rehearsal/run.sh                                   # run it
#   TRANSCRIPT=scripts/rehearsal/LAST_RUN.txt scripts/rehearsal/run.sh    # run it and keep the transcript
#   REHEARSAL_PORT=18545 scripts/rehearsal/run.sh              # if 8545 is taken
#
# What it proves, on a real EVM node (anvil, chain id 1990, paris hardfork):
#   - the 88-byte calldata `transfer(to, amount) || "RWFT" || UETR` really executes, and the chain reader reads the
#     reference back from the transaction input (a plain 68-byte transfer carries none);
#   - init -> import -> pay -> event add -> status -> allocate -> report build -> anchor, using the printed `cast` lines;
#   - S1 (two equal invoices + one plain transfer = unresolved/ambiguous), S2 (second allocation of the same transfer
#     is rejected event_overallocated), S3 (one signed allocation), S4 (two referenced 2.50 transfers settle INV-P with
#     zero signatures), and `cast call anchorOf` equals the report hash.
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
PORT="${REHEARSAL_PORT:-8545}"
RPC="http://127.0.0.1:${PORT}"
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
    if ps -p "$ANVIL_PID" -o command= 2>/dev/null | grep -q -- "anvil.*--port ${PORT}"; then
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
if nc -z 127.0.0.1 "$PORT" 2>/dev/null; then
  fail "port $PORT is already in use. Run with REHEARSAL_PORT=<free port>. (Not killing anything: it is not ours.)"
fi
WORK="$(mktemp -d "${TMPDIR:-/tmp}/remitweft-rehearsal.XXXXXX")"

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

LEDGER="$WORK/remitweft.ledger.json"
rw() { (cd "$WORK" && node "$CLI" "$@" --ledger-file "$LEDGER"); }
# `rw` runs the bundle; $* shown for the transcript
show() { say "    \$ remitweft $*"; }

step "start anvil (chain id 1990, paris) on $RPC"
anvil --chain-id 1990 --hardfork paris --port "$PORT" --host 127.0.0.1 --silent >"$WORK/anvil.log" 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 50); do
  kill -0 "$ANVIL_PID" 2>/dev/null || fail "anvil exited early: $(cat "$WORK/anvil.log")"
  [[ "$(cast chain-id --rpc-url "$RPC" 2>/dev/null || true)" == "1990" ]] && break
  sleep 0.2
done
assert_eq "chain id" "$(cast chain-id --rpc-url "$RPC")" "1990"
say "    anvil pid $ANVIL_PID (will be stopped by exact PID on exit)"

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
step "init: ledger owned by the treasury, payer = signer = treasury, verifier = the deployed ReportAnchor, mode local-fixture"
SALT="0x$(printf 'ab%.0s' $(seq 1 32))"
show "init --owner $TREASURY --payer $TREASURY --signer $TREASURY --verifier $ANCHOR --salt $SALT --mode local-fixture"
rw init --owner "$TREASURY" --payer "$TREASURY" --signer "$TREASURY" --verifier "$ANCHOR" --salt "$SALT" --mode local-fixture
LEDGER_ID="$(rw status --json | jq -er '.ledger.id')"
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

step "pay: one PLAIN 5.00 transfer (68-byte calldata) and two 2.50 transfers carrying INV-P's reference (88-byte calldata)"
SIGNER_FLAG='--private-key $TREASURY_KEY' # printed verbatim by the CLI; expanded by the shell below (PUBLIC anvil key #0)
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
show "status"
STATUS_TXT="$(rw status)"
say "$STATUS_TXT" | sed 's/^/        /'
STATUS="$(rw status --json)"
assert_eq "INV-A status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-A") | .status')" "unresolved"
assert_eq "INV-B status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-B") | .status')" "unresolved"
assert_eq "INV-P status" "$(printf '%s' "$STATUS" | jq -er '.view.invoices[] | select(.endToEndId=="INV-P") | .status')" "settled"
assert_eq "INV-P evidence labels" "$(printf '%s' "$STATUS" | jq -c '[.view.invoices[] | select(.endToEndId=="INV-P") | .allocations[].label]')" '["CHAIN","CHAIN"]'
assert_eq "signatures in the ledger" "$(jq '.report.allocations | length' "$LEDGER")" "0"
assert_eq "the plain transfer is ambiguous" "$(printf '%s' "$STATUS" | jq -er --arg t "$TX_PLAIN" '.view.events[] | select(.txHash==$t) | .ambiguous')" "true"
assert_contains "the unresolved wording" "$STATUS_TXT" "5.00 received, 5.00 still owed, allocation unresolved"

step "allocate: ask to settle BOTH invoices with the same 5.00 transfer; the second must be rejected (S2)"
for inv in INV-A INV-B; do
  show "allocate request --invoice $inv --event $TX_PLAIN:0 --amount 5.00 --out $inv.json --cast-signer='$SIGNER_FLAG'"
  rw allocate request --invoice "$inv" --event "$TX_PLAIN:0" --amount 5.00 --out "$inv.json" --cast-signer="$SIGNER_FLAG" | sed 's/^/        /'
done
assert_eq "request file is EIP-712 typed data" "$(jq -c '[.primaryType, .domain.name, .domain.chainId, (.types | keys)]' "$WORK/INV-A.json")" '["Allocation","RemitWeft",1990,["Allocation","EIP712Domain"]]'
sign() { # inv -> signature, using the printed `cast wallet sign` line
  local cmd
  cmd="$(rw allocate request --invoice "$1" --event "$TX_PLAIN:0" --amount 5.00 --out "$1.json" --cast-signer="$SIGNER_FLAG" --json | jq -er '.signCommand')"
  (cd "$WORK" && eval "$cmd") || fail "cast wallet sign failed"
}
SIG_A="$(sign INV-A)"
SIG_B="$(sign INV-B)"
[[ "$SIG_A" =~ ^0x[0-9a-f]{130}$ ]] || fail "INV-A signature is not 65 bytes: $SIG_A"
ok "cast wallet sign --data --from-file produced two 65-byte signatures"
show "allocate add --request INV-A.json --signature $SIG_A"
OUT="$(rw allocate add --request INV-A.json --signature "$SIG_A")"
say "$OUT" | sed 's/^/        /'
assert_contains "INV-A accepted as SIGNER evidence" "$OUT" "allocated to INV-A, signed by $TREASURY (SIGNER)"
show "allocate add --request INV-B.json --signature $SIG_B"
if OUT="$(rw allocate add --request INV-B.json --signature "$SIG_B" --json 2>&1)"; then fail "the second allocation of the same transfer was accepted"; fi
say "$OUT" | sed 's/^/        /'
assert_eq "second allocation rejected with" "$(printf '%s' "$OUT" | jq -er '.error.code')" "event_overallocated"
show "allocate request --invoice INV-B --event $TX_PLAIN:0 --amount 5.00   (the pre-check refuses it too)"
if OUT="$(rw allocate request --invoice INV-B --event "$TX_PLAIN:0" --amount 5.00 --out INV-B2.json 2>&1)"; then fail "the pre-check let an over-allocation through"; fi
say "$OUT" | sed 's/^/        /'
assert_contains "pre-check rejection" "$OUT" "[event_overallocated]"

step "keystore signer form: the same request signed through a keystore gives the identical signature (RFC 6979)"
cast wallet import rehearsal-ks --private-key "$TREASURY_KEY" --keystore-dir "$WORK/ks" --unsafe-password rehearsal >/dev/null
KS_SIG="$(cast wallet sign --data --from-file "$WORK/INV-A.json" --keystore "$WORK/ks/rehearsal-ks" --password rehearsal)"
assert_eq "keystore signature equals the private-key signature" "$KS_SIG" "$SIG_A"

step "status after the allocation (S3: INV-A settled by SIGNER, INV-B gets nothing from that transfer)"
show "status"
rw status | sed 's/^/        /'
STATUS="$(rw status --json)"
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
assert_eq "report mode" "$(jq -er '.mode' "$WORK/report.json")" "local-fixture"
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

step "the CLI sent nothing itself: the treasury account's transactions are exactly the setup plus our printed lines"
# mint (1) + ReportAnchor deploy (1) + three payments (3) + one anchor (1)
assert_eq "treasury nonce" "$(cast nonce "$TREASURY" --rpc-url "$RPC")" "6"

# informational only (not a check): gas on anvil with the MOCK token. The real QUSDC contract will use a different amount per transfer.
say "    gas used on anvil (mock token; use as a rough guide only):"
say "      plain transfer (68-byte calldata)      $(cast receipt "$TX_PLAIN" gasUsed --rpc-url "$RPC")"
say "      referenced transfer (88-byte calldata) $(cast receipt "$TX_REF1" gasUsed --rpc-url "$RPC")"
say "      anchor(salt, hash, seq)                $(cast receipt "$ANCHOR_TX" gasUsed --rpc-url "$RPC")"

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
say "  anchored report   $HASH (seq 1), anchorOf == report hash, keccak256(report.json) == hash"
say "================================================================================"
