# Local fixtures (not mainnet)

**These are LOCAL FIXTURES.** Nothing in this folder was read from QIE mainnet.

- Every report here says `"mode": "local-fixture"`, and `remitweft-verify` prints a banner for it.
- The signing keys are the **public test keys** of `@remitweft/core/testkit` (derived from fixed labels). They are not secret, hold nothing, and must never be funded or reused.
- The chain data (`*.chain.json`) is **synthetic**: receipts and transactions built by `@remitweft/chain`'s `syntheticTx`, with made-up block numbers (around 5,000,000) and a made-up ReportAnchor address (`0x…00aa`). The "anchors" and "payer bindings" in it are entries written by the fixture builder, not contract state.
- Everything is deterministic. `pnpm --filter remitweft-verify fixtures` rebuilds the files byte for byte, and a test fails if the committed files differ from a fresh build.

Run one (from the repository root):

```sh
pnpm verify fixtures/local/s3-signed.report.json --fixture fixtures/local/s3-signed.chain.json
```

Every chain file names the simulated registry it trusts (`"trustedAnchor": "0x…00aa"`). The verifier believes that address and never the one a report names; a `--anchor <address>` next to it must be the same address (a different one gives UNDETERMINED, `trust_conflict`, and nothing is read), and a chain file that names none (with no `--anchor`) gives UNDETERMINED. A pass here is always exit `3` and ends `VALID (SIMULATED: local fixture, registry named by the chain file)`: a recorded file is never the pinned registry on the live chain. The banner prints which simulated registry is trusted. A mainnet report is different: it is only ever checked against the ReportAnchor the verifier trusts (pinned in the build, or `--anchor <address>`). The `wrong-verifier` fixture shows the rule with nothing but `--fixture`:

```sh
pnpm verify fixtures/local/wrong-verifier.report.json --fixture fixtures/local/wrong-verifier.chain.json                                                      # INVALID: wrong_verifier
pnpm verify fixtures/local/wrong-verifier.report.json --fixture fixtures/local/wrong-verifier.chain.json --anchor 0x00000000000000000000000000000000000000bb   # UNDETERMINED: the chain file trusts ...aa, you named ...bb, and they must agree
```

| Fixture | Expected verdict | What it shows |
|---|---|---|
| `s1-ambiguous` | VALID | Two equal invoices, one plain transfer: both invoices `unresolved`, the transfer `ambiguous`. The honest "evidence insufficient" state. |
| `s3-signed` | VALID | The same transfer allocated to invoice A by a signed allocation: A `settled` (SIGNER), B `outstanding`. |
| `s4-partial-referenced` | VALID | Two 25 transfers whose calldata carries A's reference: A `settled` with zero signatures (CHAIN). |
| `superseded` | VALID, with a note | Seq 1 is anchored and a newer seq 2 exists: still checked as disclosed, flagged "superseded by seq 2". |
| `s2-double-allocation` | INVALID: `accounting` / `event_overallocated` | The same 50 transfer signed to both A and B. Anchored as disclosed, so only the rule fails. |
| `s6-tampered-amount` | INVALID: `signatures`, `anchor` | A signed allocation edited after signing (30 to 50). |
| `s6-tampered-txhash` | INVALID: `signatures`, `accounting`, `anchor` | An allocation re-pointed at a transaction that is not in the report. |
| `s6-tampered-signer` | INVALID: `signatures`, `anchor` | An allocation claiming an unauthorized signer. |
| `s6-invoice-amount` | INVALID: `accounting`, `anchor` | An invoice amount lowered after anchoring (50 to 30) so that it looks paid. |
| `s6-extra-allocation` | INVALID: `anchor` only | A correctly signed, fully consistent allocation added after anchoring. Everything checks out except that this is not the anchored report. |
| `not-anchored` | INVALID: `anchor` / `not_anchored` | A valid report whose hash was never anchored. |
| `event-not-on-chain` | INVALID: `events` / `tx_not_found` | The report cites a transfer the chain does not have. |
| `contract-payer` | VALID, with a note | `s3-signed`, but the paying wallet is a contract (its chain file says it has code). The payers check still passes; a note under it says that a contract's binding is only as strong as the contract's own call policy (an open relay can be bound by anyone), and `contractPayers` lists the wallet. |
| `payer-not-bound` | INVALID: `payers` / `payer_not_bound` | The ledger lists a paying wallet, but on the registry that wallet is bound to a different ledger (a wallet belongs to exactly one). |
| `displaced-signature` | INVALID: `references` / `reference_displaced` (and `accounting` / `event_overallocated`) | INV-REF's payment carries its UETR, so the transfer belongs to INV-REF by a reference anyone can verify. The report also discloses a genuine signature sending the same transfer to INV-SIGNED: references win, so the signature is displaced and the report is invalid until the signature is withdrawn. |
| `duplicate-uetr` | INVALID: `accounting` / `duplicate_uetr` | Two different invoices carry one UETR, so a reference in a payment would not say which invoice it pays. The owner anchored this report as disclosed; the rule alone fails. |
| `wrong-verifier` | INVALID: `ledger` / `wrong_verifier` | A report that is consistent in every respect on its own registry (`0x…00bb`: signed for it, anchored there, payers bound there), but is not the registry the chain file trusts (`0x…00aa`). `payers` and `anchor` are skipped: nothing is read from an address the report merely names. |
