# @remitweft/web

Static Vite + React + TypeScript app. The functional layer (this README) is src/engine, src/wallet and src/workspace; the pages are the design lane's.

```
pnpm --filter @remitweft/web dev        # http://localhost:5173, deep-link a step with #step-4
pnpm --filter @remitweft/web build      # tsc --noEmit + vite build -> dist/ (relative base, host anywhere)
pnpm --filter @remitweft/web test       # vitest: engine adapter, messages, live workspace (fake wallet + chain), wallet, formatting
```

## Layers

| Folder | What it is | Owner |
| --- | --- | --- |
| `src/engine` | `EngineApi`: the SPEC section 9 scenarios, `verifyReport` / `verifyReportText` for any report, `fixtures()`, the trusted anchor, the plain-sentence tables. | functional |
| `src/wallet` | EIP-1193: connect, sign an allocation, send a transaction, wait for 2 confirmations. | functional |
| `src/workspace` | The headless "Your ledger" workspace: `useWorkspace()` returns `{ state, actions }`. | functional |
| `src/components`, `src/state`, `src/judge`, `src/styles`, `src/lib` | Pages and drawing. | design |

### The workspace contract (`src/workspace/api.ts`)

```ts
const { state, actions } = useWorkspace();
```

`state` is one serialisable snapshot (wallet, trusted anchor, ledger config, `view`, payer bindings, displaced allocations, last import, report draft, anchoring, last verification, RPC sources, the one in-flight `operation`, and `gates`). `actions` are the only way to change it. Rules the pages can rely on:

- Every failure is `{ ok: false, code, plain, retryable }`; print `plain`.
- `state.gates.*` is `{ ok: true }` or `{ ok: false, code, plain }`: use it to enable a button and to say why it is disabled.
- `payWithReference`, `payPlain` and `bindPayer` need `{ confirmed: true }`. Show `quotePay()` / `quoteBindPayer()` first (they carry the sentences, including that QUSDC is REAL and that binding is PERMANENT).
- `state.operation` has explicit phases: `confirming-in-wallet`, `broadcast`, `waiting-confirmations` (n of 2), `reading-chain`, `verifying`, `done`, `failed`. A finished one stays until `dismissOperation()`.
- Amounts are base-unit strings. IMPORTED data is never shown as verified.

`WorkspaceDebug.tsx` is an unstyled page to click through the flow against a real wallet. It is not mounted anywhere.

### Trusted anchor

`resolveTrustedAnchor()` (`src/engine/anchor.ts`) is the only place that decides which ReportAnchor is believed: `REPORT_ANCHOR` pinned in `@remitweft/core`, else `VITE_ANCHOR_ADDRESS`, else none. A mainnet report is never verified against the address written inside it; with none the verdict is "undetermined". A new ledger anchors to the trusted address and refuses another one. Only when nothing is trusted may an address be typed in, and the ledger is then flagged `anchorTrust: "user-supplied"`.

### Payer binding

Each paying wallet binds itself to its ledger once, permanently, with `bindPayer(ledgerId)` on the ReportAnchor. `state.payerBindings` holds `unknown | unbound | bound-here | bound-elsewhere` per payer; `buildReport` and `anchor` are refused (`payer_not_bound`) until every payer is `bound-here`. The judge path simulates the binding in its in-memory fixture chain and says so.

### Verifying any report

`engine.verifyReportText(text, { chainFixtureText })` is for a dropped file (duplicate JSON keys are a format failure); `engine.verifyReport(object, { chainFixture })` takes a parsed value. Neither throws on garbage. A `mainnet` report is read live from QIE; a `local-fixture` report needs its recorded chain file, and without it the verdict is "undetermined". `engine.fixtures()` lists the bundled `fixtures/local` files (12 reports, each with its chain and the verdict it should get).

`loadMainnetEvidence()` loads `public/mainnet/report.json` (absent until the real mainnet run exists) and returns `{ state: "absent" | "invalid" | "present", ... }`; verify a present one with `engine.verifyReportText(loaded.text)`.

### Configuration (build time)

| Variable | Meaning |
| --- | --- |
| `VITE_ANCHOR_ADDRESS` | The deployed ReportAnchor, trusted when `REPORT_ANCHOR` is not pinned. Unset: anchoring is off ("ReportAnchor is not deployed yet: anchoring is off"). |
| `VITE_RPC_URLS` | Comma-separated JSON-RPC URLs that replace the pinned QIE RPCs. For tests only. |

### RPCs from a browser (measured 2026-11-26, Chromium)

`https://rpc1mainnet.qie.digital` answers (first call about 3 s including TLS, then about 0.3 s). `https://evm-rpc.qie.digital` answers its CORS preflight with 204 and allow-methods but no `Access-Control-Allow-Origin`, so the browser refuses every call ("Failed to fetch"). Each RPC gets one `eth_chainId` probe and only usable ones go to the reader, so a browser verification is single-source and says "1 of 2 RPCs". The command line can use both.

## The verifier

The verifier is `remitweft-verify` (packages/verify), called from `src/engine/verifier.ts`, a thin adapter: it passes the trusted anchor and maps the result to plain sentences. Plain sentences for codes come from the verifier's own table (`CODE_PLAIN`).

## Browser E2E against a local chain

`pnpm --filter @remitweft/web e2e:chain` (not part of `test`). Needs anvil, cast and forge on PATH. It starts anvil (chain id 1990) with MockQUSDC at the pinned QUSDC address and a fresh ReportAnchor (the same setup as `scripts/rehearsal/run.sh`), starts the dev server with `VITE_RPC_URLS` and `VITE_ANCHOR_ADDRESS` pointing at them, and opens `e2e/chain/harness.html` in headless Chromium (`playwright-core`; set `E2E_CHROMIUM=/path/to/chrome` to pick a browser). A small EIP-1193 shim stands in for the wallet and forwards to anvil, which signs for its public dev account. The runner drives the real workspace actions: connect, create ledger, import sample, report refused while the payer is unbound, bind payer, pay with reference (CHAIN), pay plain, sign (SIGNER), build, anchor, verify VALID; then the separate `remitweft-verify` program re-checks the browser's report (VALID; a tampered copy INVALID; another registry `wrong_verifier`). Only public anvil keys and a local node are involved; processes it starts are stopped by exact PID.

## Tests

`pnpm --filter @remitweft/web test` runs vitest with a fake EIP-1193 wallet and a fake QIE chain (`src/workspace/fake-qie.ts`, test support only). Nothing talks to a network and no test moves funds.
