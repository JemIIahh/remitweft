# RemitWeft

Reconciles what a treasury **instructed** (ISO 20022 `pain.001.001.09`) against what actually **settled** as QUSDC on QIE mainnet, and refuses to call an invoice paid unless the evidence supports it.

> A treasury owes one supplier 50 QUSDC on each of two invoices. The supplier receives one transfer of 50. The chain proves 50 arrived. It does not say which invoice it paid. RemitWeft's answer: **50 received, 50 still owed, allocation unresolved.**

Track: Developer Infrastructure & Tooling (QIE Hackathon 3.0).

**Live demo: https://jemiiahh.github.io/remitweft/** (the judge path walks through all six scenarios; no wallet needed). **Demo video: https://www.youtube.com/watch?v=ARMojhaxWfc** `ReportAnchor` on QIE mainnet: [`0x1c7cf660bd5e858360e261cab59f3cd1638f8bc0`](https://mainnet.qie.digital/address/0x1c7cf660bd5e858360e261cab59f3cd1638f8bc0).

## Status

| Part | State |
|---|---|
| Accounting engine, pain.001 parser, verifier, treasury CLI, web app | built and tested (see "Check it yourself") |
| `ReportAnchor` contract | **deployed on QIE mainnet** at `0x1c7cf660bd5e858360e261cab59f3cd1638f8bc0` ([tx](https://mainnet.qie.digital/tx/0x652ee780ae4566be7759b812a3fcae1447d6fee036872b6008558c89f34dec21)) and pinned in the verifier |
| Real mainnet evidence (payments, anchored report) | **pending** the funded run in [`docs/RUNBOOK-mainnet.md`](docs/RUNBOOK-mainnet.md) |
| Everything you can run today | local fixtures and a full rehearsal on a local chain, all labeled as such |

Nothing here was processed by the QIE ISO 20022 gateway, and nothing claims to be. [`docs/EVIDENCE.md`](docs/EVIDENCE.md) records what was measured against the gateway and the chain, and why RemitWeft does not depend on the gateway.

## Verify a report (no wallet, no key, no gas)

Needs Node 22+ and pnpm.

```sh
pnpm install

# a valid report: one invoice settled by a signed allocation, the other still outstanding
pnpm verify fixtures/local/s3-signed.report.json --fixture fixtures/local/s3-signed.chain.json

# the same 50 assigned to both invoices: rejected, although both signatures are genuine and the report is anchored
pnpm verify fixtures/local/s2-double-allocation.report.json --fixture fixtures/local/s2-double-allocation.chain.json

# a report edited after it was anchored: rejected, and the verifier says which check caught it
pnpm verify fixtures/local/s6-tampered-amount.report.json --fixture fixtures/local/s6-tampered-amount.chain.json
```

Exit codes (the machine-readable truth; the last printed line says the same thing in words):

| Code | Meaning |
|---|---|
| `0` | VALID against the **pinned** ReportAnchor, read from the live QIE chain. Nothing weaker ever exits 0 |
| `3` | Valid, but only against a **simulated** registry (a local fixture's chain file) or a registry that is **not pinned** (supplied with `--anchor`, or a local chain). The last line says which, e.g. `VALID (SIMULATED: local fixture, registry named by the chain file)` |
| `1` | INVALID, with the check that caught it |
| `2` | Could not be determined (for example the chain was unreachable), or a usage error |

The fixture commands above therefore exit `3`: they are simulated.

These are **local fixtures**: the verifier prints a banner saying the chain facts come from a recorded file, not QIE mainnet. A `mode: "mainnet"` report is only ever checked against live QIE RPC and against one trusted `ReportAnchor` address; until that contract is deployed and pinned, the verifier refuses mainnet reports unless you name the registry you trust with `--anchor <address>`.

More examples in `fixtures/local/`: two partial payments settling one invoice with no signature (`s4-partial-referenced`), a report naming a registry of its own (`wrong-verifier`), a wallet that never bound itself to the ledger (`payer-not-bound`), a signature overridden by the payment's own reference (`displaced-signature`).

## How it decides

Three kinds of fact, never blended:

| Label | What it is | Who vouches |
|---|---|---|
| **CHAIN** | a QUSDC `Transfer` log, and a reference carried in that payment's calldata | QIE mainnet; anyone can re-read it |
| **SIGNER** | an EIP-712 allocation signed by an authorized treasury signer | the signer's key |
| **IMPORTED** | the instruction itself: invoice amount, parties, ids | the file; never treated as verified |

A transfer alone never settles an invoice. An invoice is settled in one of two ways:

1. **The payment names its invoice.** QUSDC's `transfer` accepts trailing calldata, so the treasury appends `RWFT` + the instruction's 16-byte UETR to the payment. Anyone can read it back from the transaction. No signature, no gateway.
2. **A treasury signer says so.** For a plain payment, an authorized signer signs an allocation that binds the exact invoice, the exact transfer event (chain id, token contract, tx hash, log index), the amount, the ledger and the registry contract.

Rules the verifier enforces over the whole ledger: a transfer is never allocated beyond the amount it moved; an invoice is never allocated beyond what it is for; a payment's own reference wins over a signature; re-importing a batch or replaying a signature changes nothing; a paying wallet counts only if that wallet bound itself to the ledger on chain; a report is checked only against one trusted registry address, never the address written inside the report.

What verification proves, and what it cannot, is printed at the end of every run. In short: it verifies the **disclosed** ledger. It cannot show that the treasury disclosed every invoice it owes. Full rules: [`docs/SPEC.md`](docs/SPEC.md).

## Check it yourself

```sh
pnpm test                         # engine, chain reader, verifier, CLI, web
pnpm typecheck
cd contracts && forge test        # ReportAnchor (needs Foundry)

bash scripts/rehearsal/run.sh     # the whole mainnet flow on a local chain, zero funds (needs Foundry)
pnpm --filter @remitweft/web e2e:chain   # the web app's real actions in a headless browser against a local chain

pnpm --filter @remitweft/web dev  # the web app
```

The rehearsal starts a local chain with chain id 1990, places a mock token at the QUSDC address, and drives the real CLI through import, a plain payment, two referenced payments, wallet binding, signing, a rejected double allocation, a signature displaced by a reference and withdrawn, anchoring, and the real verifier (VALID, then INVALID on a tampered copy). It never touches a real network.

## What is in the repository

| Path | What |
|---|---|
| `packages/core` | accounting engine, pain.001.001.09 parser, hashing, EIP-712 types (no network, no UI) |
| `packages/chain` | read-only QIE reader: every answer cross-checked across RPC endpoints at one pinned block |
| `packages/verify` | `remitweft-verify`: the standalone verifier (one-file bundle) |
| `packages/cli` | `remitweft`: the treasury tool. It prints every command that would spend funds; it never sends one and never holds a key |
| `contracts` | `ReportAnchor`: append-only report hashes per ledger, and a permanent wallet-to-ledger binding. No admin, no upgrade, no funds |
| `apps/web` | the web app: demo path, live ledger, report verification |
| `fixtures/` | sample instruction files, local fixtures, recorded real mainnet transfers used to test chain decoding |
| `docs/` | [`SPEC.md`](docs/SPEC.md), [`EVIDENCE.md`](docs/EVIDENCE.md), [`RUNBOOK-mainnet.md`](docs/RUNBOOK-mainnet.md) |

## Limits worth knowing

- One paying wallet serves exactly one ledger, permanently. That is what stops a treasury claiming someone else's payment, and one transfer counting in two ledgers.
- The parser validates structure only (no XSD), supports `pain.001.001.09` only, and expects wallets in `Othr/Id` and `Ccy="QUSDC"`.
- A payment made through a contract wallet or a multicall carries no usable reference; it needs a signed allocation.
- In a browser only one of the two QIE RPC endpoints is reachable (the other blocks cross-origin requests), so in-browser verification is single-source and says so. The command-line verifier uses both.

## License

MIT
