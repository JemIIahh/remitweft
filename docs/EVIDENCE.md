# Evidence: what is real, what is sample, how the link is made

Measured **2026-11-26** against QIE mainnet (chain 1990). Every command below is read-only and reproducible without a wallet or key.

## 0. Status at a glance

| # | Item | Status |
|---|---|---|
| 1 | QIE ISO 20022 gateway: can an instruction reference be traced to a mainnet transfer? | **Measured.** A link exists *inside* the gateway but is API-key gated; not readable by a third party. See §1 |
| 2 | Is there an on-chain place to carry an instruction reference? | **Measured.** Yes: QUSDC `transfer` accepts trailing calldata. See §2 |
| 3 | Real mainnet QUSDC transfers decode correctly | **Measured** on 4 real third-party transfers (decoding only; not RemitWeft payments). See §3 |
| 4 | A real RemitWeft end-to-end example (sample pain.001 + real payments carrying a UETR + wallet binding + signed allocation + anchored report) | **Owner-gated**: needs the treasury wallet funded (QIE gas + a few QUSDC). Commands are in `docs/RUNBOOK-mainnet.md`; nothing is faked in the meantime. See §4 |
| 5 | `ReportAnchor` deployed on QIE mainnet | **Done 2026-11-30.** `0x1c7cf660bd5e858360e261cab59f3cd1638f8bc0`, tx `0x652ee780ae4566be7759b812a3fcae1447d6fee036872b6008558c89f34dec21`, block 12291250, from `0xb3704310e72538342b0cb28ee41d62e77d64f7be`. Receipt status 1 on both RPCs, `VERSION()` = `remitweft.anchor/v1`, runtime bytecode identical to the compiled contract. Pinned as `REPORT_ANCHOR` |
| 6 | The same flow end to end on a local chain (chain id 1990, mock token at the QUSDC address) | **Done, zero funds**: `bash scripts/rehearsal/run.sh` (the real CLI and the real verifier: VALID, then INVALID on a tampered copy) and `pnpm --filter @remitweft/web e2e:chain` (the web app's real actions in a headless browser). Both are local rehearsals and say so |

Rule used throughout: **a sample is never described as gateway-processed.** Imported instructions carry `source: "sample" | "uploaded"`; `"gateway"` is rejected unless a real gateway record id is supplied, and we have none.

## 1. The gateway dependency (checked first)

```sh
curl -s https://api.iso.qie.digital/health
curl -s https://api.iso.qie.digital/v1/network
curl -s https://api.iso.qie.digital/openapi.json
curl -si https://api.iso.qie.digital/v1/transactions/0x00…01   # → 401 {"error":"unauthorized","message":"API key required"}
```

What the gateway (v0.2.0) says about itself:

- Pinned network: mainnet, chain 1990, QUSDC `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, 2 confirmations. Inbound schemas `pain.001.001.03` and `pain.001.001.09`.
- Routes (all `X-Api-Key`): `POST /v1/pain.001/parse`, `POST /v1/pain.001/prepare` ("unsigned transactions and settlement records"), `GET /v1/instructions/{id}[/settlement|/report]`, `POST /v1/instructions/{id}/broadcast` ("attach a broadcast tx hash"), `POST /v1/instructions/{id}/institution-confirm` (partner-only), `GET /v1/transactions/{txHash}` ("payment view if linked, otherwise a plain chain record").
- UETR algorithm published at `/v1/network`: `SHA-256("qie:{chainId}:{instructionId}")` with RFC 4122 version/variant bits.
- Limits it states: `officialXsd: false` for both versions (`schemaPack: "structural"`); OpenAPI text says "Phase 1 is testnet only" while `/v1/network` reports `mainnetEnabled: true`; "not a claim of ISO 20022 certification, bank acceptance, or SWIFT membership".

**Finding.** The instruction → transaction link exists as a gateway-side record (`prepare` → `broadcast` attaches the tx hash → `transactions/{txHash}` returns the linked payment view). It is not on chain, not publicly readable, and there is no self-serve key. A third party (or a judge) cannot verify it. So:

- RemitWeft does **not** rely on the gateway. Imported instructions are labeled `sample`/`uploaded`.
- The link RemitWeft uses is one anyone can verify: §2.
- If QIE issues a key, the gateway record id can be attached to a batch (`source: "gateway"`) as an additional, clearly labeled, *unverifiable-by-the-verifier* attestation. It is never counted as evidence.

## 2. The explicit reference, carried on chain

QUSDC's `transfer(address,uint256)` ignores extra calldata. Simulated on mainnet with `eth_call`, from a funded holder:

```text
exact calldata (68 bytes)            → true
+16-byte suffix (84 bytes)           → true
+32-byte suffix (100 bytes)          → true
```

So the treasury can append a tagged reference to the payment transaction itself:

```
0xa9059cbb ‖ to(32) ‖ amount(32) ‖ 0x52574654 ("RWFT") ‖ UETR(16)      // 88 bytes
```

The `UETR` is the instruction's own `PmtId/UETR` from the pain.001.001.09 file. Anyone can read it back from `eth_getTransactionByHash(...).input` and match it to the instruction. It is verifiable by anyone with an RPC, needs no signature and no gateway. It only counts when the tx is a direct QUSDC `transfer` with exactly one QUSDC `Transfer` log (so a reference can't be ambiguous between events). Transfers made through contract wallets or multicalls carry no usable reference and fall back to a signed allocation.

Reproduce the simulation:

```sh
Q=0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5
H=0x9fe8f5497180976fcefee773dd5778db73e01047        # any address holding a little QUSDC
D=$(cast calldata 'transfer(address,uint256)' 0x0000000000000000000000000000000000000001 1)
cast call $Q --data $D                                    --from $H --rpc-url https://rpc1mainnet.qie.digital   # plain
cast call $Q --data ${D}525746541a9bf447aeb45f11a501e747028260a2 --from $H --rpc-url https://rpc1mainnet.qie.digital   # with RWFT+UETR suffix
# both return 0x…01 (true). Re-run 2026-11-26, results identical.
```

## 3. Real mainnet transfers decode correctly (third-party, decoding only)

Four real QUSDC transfers from the last ~10 000 blocks, recorded in `fixtures/mainnet/third-party-transfers.json` (labeled third-party; they are not RemitWeft payments and are never presented as such):

| tx | block | shape | reference? |
|---|---|---|---|
| `0x13d3f44e…8f9e` | 12181304 | direct `transfer`, 50 000 units (0.05 QUSDC), 68-byte calldata, 1 log | none (plain, ambiguous in an invoice context) |
| `0x9d97b7f9…ab3da` | 12187529 | contract-mediated (2 logs) | none: `tx.to` is not QUSDC |
| `0x4f6368b5…8d70` | 12187812 | contract-mediated, 356-byte input | none |
| `0x5346fd19…a67d` | 12187846 | contract-mediated, 356-byte input | none |

Field provenance for any reconciled item:

| Field | Comes from | Label |
|---|---|---|
| chain id, token contract, tx hash, log index, block, from, to, value | the `Transfer` log in the tx receipt | CHAIN |
| UETR in calldata suffix | `eth_getTransactionByHash` input | CHAIN |
| invoice id, supplier name, amount due, debtor/creditor wallet, UETR in file | the pain.001.001.09 instruction | IMPORTED |
| which invoice an unreferenced transfer settles | an EIP-712 allocation signed by an authorized signer (names invoice, event, amount, ledger, chain, verifier contract) | SIGNER |

## 4. Real RemitWeft end-to-end (owner-gated)

Needs: a treasury wallet you control, ~0.5 QIE for gas, ~15 QUSDC, and a second address as the supplier. Amounts are scaled down from the brief's "50" to **5.00 / 2.50 + 2.50** QUSDC (only ratios matter to the verifier), so the cost stays negligible.

1. Deploy `ReportAnchor`.
2. Bind the paying wallet to the ledger (`bindPayer`, one transaction, permanent: one wallet serves exactly one ledger).
3. Scenario A: one **plain** 5.00 QUSDC transfer to the supplier against two equal 5.00 invoices → real on-chain ambiguity.
4. Scenario B: two 2.50 QUSDC transfers **carrying INV-P's UETR** → one invoice settled with zero signatures.
5. Sign one allocation for scenario A, build the report, anchor its hash, run the verifier.
6. Pin the deployed address as `REPORT_ANCHOR` (`packages/core/src/constants.ts`); until then the verifier needs `--anchor <address>`.

`docs/RUNBOOK-mainnet.md` has every command, marks each step that spends funds, and mirrors the local rehearsal exactly. The treasury CLI prints the commands; it never sends a transaction and never holds a key.

## 5. Why the verifier pins one registry and requires wallet binding

An adversarial review of the first version found two ways to make a false report verify, both fixed before anything was deployed:

- **A registry of its own.** The verifier originally read the anchor from the contract address written inside the report. An outsider could deploy a contract there (even one with byte-identical runtime code whose constructor pre-wrote storage) and "anchor" a forged report under a real treasury's ledger id. The verifier now trusts exactly one registry address, pinned in the code or named by the person running it, and reads nothing from an address a report merely names.
- **Someone else's payment.** `ledger.payers` was self-declared, so a treasury could list another customer's wallet and claim that customer's payment to the same supplier. A paying wallet now counts only if that wallet itself bound itself to the ledger on chain (`bindPayer`), exclusively and permanently, which also stops one transfer being counted in two ledgers.
