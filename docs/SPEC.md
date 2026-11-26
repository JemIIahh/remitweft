# RemitWeft — specification (v1, normative)

RemitWeft reconciles what a treasury **instructed** (ISO 20022 `pain.001.001.09`) against what **settled** as QUSDC `Transfer` events on QIE mainnet (chain 1990). It marks an invoice paid only when the evidence supports it. When it does not, it says so.

Three kinds of fact, never blended. Every screen, report line and verifier line carries one of these labels:

| Label | Meaning | Who vouches |
|---|---|---|
| **CHAIN** | A QUSDC `Transfer` log (and, when present, a reference carried in that tx's calldata) | QIE mainnet; any verifier re-reads it |
| **SIGNER** | An allocation signed (EIP-712) by an authorized treasury signer | the signer's key |
| **IMPORTED** | The pain.001 instruction: invoice amount, parties, ids | the treasury / the file; *never* checked against chain except via the two labels above |

## 1. Pinned constants

- `CHAIN_ID = 1990`. RPCs: `https://rpc1mainnet.qie.digital`, `https://evm-rpc.qie.digital` (cross-check both when possible). `eth_getLogs` is capped at 10 000 blocks, so the verifier reads **by transaction hash**, never by log scan.
- `QUSDC = 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` (QIE developer portal), 6 decimals. Stored lowercase in data, checksummed for display.
- `MIN_CONFIRMATIONS = 2` (same as the QIE ISO gateway's `/v1/network`).
- `REPORT_ANCHOR` = the ONE deployed `ReportAnchor` contract on QIE mainnet, pinned in `@remitweft/core` exactly like QUSDC. A `mode: "mainnet"` report whose `verifier` is any other address is rejected (`wrong_verifier`) before anything else is believed. Reason: the contract named inside a report is attacker-controlled input. A lookalike contract, even one with byte-identical runtime code whose constructor pre-wrote storage, could "anchor" a forged report under a real treasury's ledger id. Until the contract is deployed the constant is `null`, and the verifier refuses mainnet reports unless the person running it names the registry they trust (`--anchor <address>`).
- `TRANSFER_TOPIC0 = 0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef`.
- All amounts are integer base units (1 QUSDC = 1_000_000), carried as **decimal strings** in JSON and `bigint` in code. No floats anywhere.
- Addresses and hashes are lowercase `0x…` hex in report JSON.

## 2. Evidence step: what the QIE gateway does (measured 2026-11-26)

`https://api.iso.qie.digital` v0.2.0 exposes `POST /v1/pain.001/prepare` (unsigned txs + settlement records), `POST /v1/instructions/{id}/broadcast` (attach a tx hash), `GET /v1/transactions/{txHash}` ("payment view if linked") and a camt.054-style report. **All routes require an `X-Api-Key`; there is no self-serve key** (401 without one). So the instruction→tx link there is a gateway-side record, not something a third party can read or re-derive. The gateway also reports `officialXsd: false` for both pain.001 versions (structural validation only), and its OpenAPI text says "Phase 1 is testnet only" while `/v1/network` reports mainnet. Consequences:

1. RemitWeft **never claims gateway processing**. Imported instructions are labeled `sample` or `uploaded`. A `gateway` source is only allowed when a real gateway record id is supplied (not available to us).
2. RemitWeft does not depend on the gateway. It carries its own, independently verifiable link (§3), and falls back to signed allocations (§5).

## 3. Explicit instruction reference carried on chain

QUSDC `transfer(address,uint256)` accepts trailing calldata (verified by `eth_call` on mainnet, 2026-11-26: 16- and 32-byte suffixes both return `true`). The treasury appends a **reference suffix** to the calldata of the payment transaction:

```
calldata = 0xa9059cbb ‖ to(32) ‖ amount(32) ‖ REF_TAG(4)=0x52574654 ("RWFT") ‖ UETR(16)
```

- `UETR` = the instruction's `PmtId/UETR` from the pain.001.001.09 file (RFC 4122 UUID, 16 bytes). If the file has none, derive it with the gateway's published formula `SHA-256("qie:{chainId}:{InstrId}")[0..16]` with RFC 4122 version(5)/variant bits set, and label it `derived`. (Using the formula is compatibility only, not gateway involvement.)
- A transfer event is **chain-referenced** to instruction *I* iff all hold: the tx succeeded; `tx.to == QUSDC`; calldata is exactly 88 bytes with selector `0xa9059cbb`; decoded `to`/`amount` equal the event's `to`/`value`; the suffix tag is `RWFT` and its UETR equals *I*.uetr; the tx contains exactly one QUSDC `Transfer` log (so the suffix cannot be ambiguous between events); `event.from ∈ ledger.payers`; `event.to == I.creditorWallet`.
- Plain transfers (no suffix) and transfers inside multicall/contract wallets carry **no reference**. They stay ambiguous until a signed allocation.

## 4. Data model (report schema `remitweft.report/v1`)

```ts
Report {
  schema: "remitweft.report/v1"
  mode: "mainnet" | "local-fixture"      // fixtures are labeled; verifier prints a banner
  chainId: 1990; token: Address; verifier: Address   // verifier = ReportAnchor contract = EIP-712 verifyingContract
  ledger: { id: Hex32; owner: Address; salt: Hex32; payers: Address[]; signers: Address[] }
  seq: number                                 // 1-based position in this ledger's anchor chain
  prevReportHash: Hex32 | null
  nonce: Hex32                                // random; makes the anchored hash unguessable
  createdAt: string                           // ISO 8601, informational
  batches: Batch[]
  events: TransferEvent[]                     // every chain event the report relies on
  references: ReferenceAllocation[]           // derived (§3, §6.2); verifier recomputes and compares
  allocations: SignedAllocation[]             // §5
}
Batch { batchId: Hex32; msgId: string; version: "pain.001.001.09"; source: "sample"|"uploaded"|"gateway"; gatewayRecordId?: string; instructions: Instruction[] }
Instruction {
  invoiceKey: Hex32          // keccak256(abi.encode(keccak("remitweft/invoice/v1"), ledgerId, keccak(msgId), keccak(pmtInfId), keccak(endToEndId))) — fixed-width, so ids containing "|" etc. cannot collide
  instructionHash: Hex32     // keccak256(canonicalJson(instruction without invoiceKey/instructionHash))
  msgId, pmtInfId, endToEndId: string; instrId?: string
  uetr: Hex16; uetrOrigin: "file" | "derived"
  debtorWallet: Address; creditorWallet: Address; creditorName: string
  currency: "QUSDC"; amount: string      // base units
}
TransferEvent { chainId: 1990; token: Address; txHash: Hex32; logIndex: number; blockNumber: number; blockHash: Hex32; from: Address; to: Address; value: string; refSuffix?: Hex }   // refSuffix = the 20 trailing calldata bytes, if the tx carried them
SignedAllocation {
  invoiceKey: Hex32; instructionHash: Hex32; txHash: Hex32; logIndex: number; amount: string
  basis: "treasury-decision"
  signer: Address; signature: Hex; digest: Hex32      // digest = EIP-712 hash; verifier recomputes
}
ReferenceAllocation { invoiceKey: Hex32; txHash: Hex32; logIndex: number; amount: string }
```

Event identity everywhere: `eventKey = "1990:<token>:<txHash>:<logIndex>"` (all lowercase). Display name: chain ID + token contract + tx hash + log index.

## 5. Signed allocation (EIP-712)

```
domain  = { name: "RemitWeft", version: "1", chainId: 1990, verifyingContract: <ReportAnchor address> }
Allocation(bytes32 ledgerId, bytes32 invoiceKey, bytes32 instructionHash, address token,
           bytes32 txHash, uint32 logIndex, uint256 amount, uint8 basis)      // basis 1 = treasury-decision
```

This binds the exact invoice (identity *and* content), the transfer event, the amount, the ledger, the chain and the verifier contract. Raw XML, invoice ids and supplier details are **never** posted on chain: they live in the disclosed report; only `keccak256(canonicalJson(report))` is anchored.

## 6. Accounting rules (the engine in `@remitweft/core`, independent of any UI)

One treasury ledger spans all imported batches.

1. **Import is idempotent.** Key = `invoiceKey`. Re-importing an identical instruction is a no-op; the same key with a different `instructionHash` is a conflict and is rejected (`instruction_conflict`). Re-importing a batch leaves every total unchanged.
2. **Chain references win. They are derived first, never signed, and never stored as inputs.** Process chain-referenced events in canonical order `(blockNumber, logIndex, txHash)`; each allocates `min(eventRemaining, invoiceRemaining)` to its instruction, *ignoring signed allocations*. Signed allocations must then fit in what the references leave. Consequences, all deliberate:
   - the reference set is a pure function of (instructions, events), so the verifier recomputes it and requires equality with `report.references`;
   - a signature can never take a payment away from the invoice the payment itself names. A signed allocation that no longer fits once the references are applied is **displaced**: the engine keeps it in the draft, excludes it from every total, and raises the issue `reference_displaced`. A report that still contains a displaced allocation is INVALID (`reference_displaced`). The treasury resolves it by withdrawing that allocation (`removeSignedAllocation`); the order in which things were imported never changes the outcome;
   - earlier anchored reports are unaffected (each report is verified as disclosed); only the next report must be consistent with the new evidence;
   - a referenced transfer whose invoice is already fully covered by earlier references is shown as unallocated surplus (issue `overpaid_surplus`: "paid again / needs treasury action");
   - **a UETR is unique per ledger.** Importing an instruction whose UETR already belongs to a different `invoiceKey` is a conflict (`duplicate_uetr`) and is not applied; a report containing such a pair is INVALID. (A decoy or a re-send can therefore never silently detach a reference.)
3. **Signed allocations** are accepted iff: signature recovers to a signer in `ledger.signers`; `instructionHash` equals the imported instruction's hash; the event is a known, chain-verified `Transfer`; `event.from ∈ ledger.payers` and `event.to == invoice.creditorWallet` (`counterparty_mismatch` otherwise); `amount > 0`. A wallet only counts as a payer of this ledger if the wallet itself bound itself to it on chain (§7 `bindPayer`); the verifier checks that for every address in `ledger.payers` (`payer_not_bound`).
4. **No double counting.** At most one signed allocation per `(invoiceKey, eventKey)` pair. An identical replay (same EIP-712 digest) is ignored and changes nothing (`duplicate_ignored`). A different amount for an existing pair is `duplicate_pair_conflict`.
5. **Event cap.** For every event, `Σ allocations (reference + signed, over the whole ledger) ≤ event.value`; else `event_overallocated`.
6. **Invoice cap.** For every invoice, `Σ allocations ≤ instruction.amount`; else `invoice_overallocated`.
7. **Invoice status** (from allocations only, never from raw chain amounts):
   - `settled`: `Σ allocations == amount`
   - `partial`: `0 < Σ < amount`
   - `unresolved`: `Σ == 0` and ≥1 *candidate* event exists (`from ∈ payers`, `to == creditor`, event remainder > 0). **This is the honest "evidence insufficient" state.**
   - `outstanding`: no allocation and no candidate event
8. **Event status:** `fully_allocated`, `partially_allocated`, or `unallocated` (with the list of candidate invoices; `ambiguous` when ≥ 2).
9. **A transfer never settles an invoice by itself.** Amount equality, timing and counterparty match are shown as hints, never as evidence.

Engine reject codes (stable strings): `instruction_conflict`, `unknown_invoice`, `unknown_event`, `counterparty_mismatch`, `unauthorized_signer`, `bad_signature`, `instruction_hash_mismatch`, `wrong_ledger`, `zero_amount`, `duplicate_pair_conflict`, `event_overallocated`, `invoice_overallocated`. Non-error: `duplicate_ignored`.

Report-level codes used by `checkReportRules` and the verifier in addition: `ledger_id_mismatch`, `invoice_key_mismatch`, `digest_mismatch`, `references_mismatch`, `reference_displaced`, `duplicate_event`, `duplicate_uetr`, `malformed_report`, `wrong_verifier`, `payer_not_bound`. `checkReportRules` validates every batch, instruction and event with the SAME strict validators the engine uses on import (types, uint ranges, lowercase hex, `logIndex` a uint32 number, `source: "gateway"` only with a record id); anything else is `malformed_report`. It never coerces. Chain-read codes (`@remitweft/chain`): `rpc_unavailable`, `wrong_chain`, `tx_not_found`, `tx_failed`, `not_enough_confirmations`, `log_not_found`, `not_qusdc_transfer`, `malformed_log`, `bad_anchor_response`. `wrong_ledger` is a best-effort classification: a genuine signature by the declared signer over a different payload (another ledger or verifier contract, or fields altered after signing).

## 7. Anchoring (`contracts/src/ReportAnchor.sol`)

```
anchor(bytes32 ledgerSalt, bytes32 reportHash, uint64 expectedSeq)
   ledgerId = keccak256(abi.encode(msg.sender, ledgerSalt))
   require(expectedSeq == count[ledgerId] + 1)  ; count[ledgerId] = expectedSeq
   anchors[ledgerId][expectedSeq] = reportHash   ; emit Anchored(ledgerId, expectedSeq, reportHash, msg.sender)
view: anchorOf(ledgerId, seq) -> bytes32 ; latestSeq(ledgerId) -> uint64

bindPayer(bytes32 ledgerId)                    // called BY THE PAYING WALLET itself
   require(ledgerId != 0)                     -> EmptyLedger()
   require(ledgerOfPayer[msg.sender] == 0)    -> PayerAlreadyBound(current)
   ledgerOfPayer[msg.sender] = ledgerId       ; emit PayerBound(msg.sender, ledgerId)
view: ledgerOfPayer(address payer) -> bytes32   (0 = unbound)
```

**Payer binding** is exclusive and permanent: one paying wallet belongs to exactly one ledger, forever, and only that wallet can say so. This is what stops (a) a treasury listing someone else's wallet in `ledger.payers` and claiming that party's payment to the same supplier, and (b) one transfer being counted in two ledgers of the same owner. It works for contract wallets (the wallet makes the call). A wallet that pays for several entities needs one wallet per ledger in v1; that limit is deliberate. Two consequences are deliberate and stated here so nobody reads more into a binding than it says: (1) a binding is a one-time consent by an ADDRESS, so it covers that address's transfers made before the binding as well as after, and it survives the address changing hands; (2) a CONTRACT payer is only as strong as the contract's own call policy — a contract that relays arbitrary calls (a multicall, a router, a smart account with an unguarded `execute`) can be made by anyone to call `bindPayer`, so the verifier reports whether each payer is a contract (code at the pinned block) and says so next to its binding. A guarded multisig such as Safe is fine; an open relay is not.

Only the ledger owner (the address that derived `ledgerId`) can write to a ledger. Append-only; a later anchor supersedes (verifier reports "superseded by seq N" but still checks the disclosed one). `reportHash = keccak256(utf8(canonicalJson(report)))`; canonical JSON = sorted keys, no whitespace, strings/ints/bool/null/arrays/objects only. `ReportAnchor` has no admin, no upgrade, no token custody. Compile with `evm_version = paris`.

## 8. Verifier (`@remitweft/verify`, `remitweft-verify <report.json>`)

Read-only: no wallet, no key, no gas. Checks, each reported PASS/FAIL with a plain reason:

1. Schema + canonical hash computed. The raw JSON text is parsed strictly: duplicate object keys are rejected (`malformed_report`), because the hash would cover one value while another reader shows the other. 2. `ledger.id == keccak256(owner, salt)`, and `report.verifier == REPORT_ANCHOR` (`wrong_verifier`); every address in `ledger.payers` is bound to this ledger on that contract (`payer_not_bound`). 3. Each event re-read from QIE by tx hash: `eth_chainId == 1990`, receipt `status == 1`, ≥ `MIN_CONFIRMATIONS`, `blockHash` matches, log at `logIndex` is `QUSDC.Transfer` and `from/to/value` match, `to`/`from` expected. 4. Reference suffix re-read from the tx input. 5. `references` recomputed and equal. 6. Every signature recovered, signer ∈ `ledger.signers`, typed data matches the disclosed instruction. 7. Rules 4–6 hold over the whole ledger. 8. `anchorOf(ledger.id, seq) == reportHash` on the contract named in the report, and the contract has code. The anchor is read on every reachable RPC at one pinned block (`min head − (MIN_CONFIRMATIONS − 1)`) and the answers must agree, so an anchor becomes visible only after `MIN_CONFIRMATIONS`. The confirmation depth of every event uses the lowest head any RPC reports. The verifier prints how many independent RPC endpoints backed each answer. 9. Print resulting invoice statuses, flagged by label (CHAIN / SIGNER / IMPORTED).

A modified report fails with the exact reason (`report_hash_mismatch`, `event_mismatch`, `event_overallocated`, …).

**What it proves:** the disclosed ledger is internally consistent, the cited events are real QUSDC transfers on chain 1990, each signed allocation came from an authorized signer, and the disclosed report is the one the owner anchored. **What it cannot prove:** that the treasury disclosed *every* invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was *meant* for a given invoice (that is exactly what the signature says); that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself). Printed verbatim at the end of every run.

## 9. Demo scenarios (tests + fixtures; real-mainnet versions are owner-gated)

- **S1** two equal invoices (A, B) to one supplier + one plain transfer equal to one invoice → both `unresolved`, event `ambiguous`.
- **S2** full amount signed to both A and B on the same event → engine rejects the second (`event_overallocated`); a report containing both fails verification.
- **S3** sign A only → A `settled`, B `outstanding`, signer shown as SIGNER, transfer as CHAIN.
- **S4** two partial transfers carrying A's reference → A `settled` with zero signatures (CHAIN-referenced).
- **S5** duplicate replay → totals unchanged; conflicting duplicate → `duplicate_pair_conflict`.
- **S6** tampered report (amount, txHash, signer, or an added allocation) → verifier rejects and names the failed check.

Fixtures are labeled `mode: "local-fixture"` and the verifier prints a banner for them. The real mainnet run replaces them once the treasury wallet is funded.
