# @remitweft/web

Static Vite + React + TypeScript app: judge-path walkthrough, ledger board, evidence drawer, allocate dialog, verifier panel, pain.001 import.

```
pnpm --filter @remitweft/web dev        # http://localhost:5173, deep-link a step with #step-4
pnpm --filter @remitweft/web build      # tsc --noEmit + vite build -> dist/ (relative base, host anywhere)
pnpm --filter @remitweft/web test       # vitest: formatting, status mapping, mock rules, wallet signer
```

## Wiring the real engine

The UI talks to the engine only through `src/engine/api.ts` (`EngineApi` / `Session`). `src/engine/index.ts` picks the implementation:

```ts
export const engine: EngineApi = mockEngine;   // swap for realEngine from ./real
```

`real.ts` must implement `EngineApi.scenarios()/open(id)` and, per `Session`: `info()`, `view()` (the `LedgerView` from `@remitweft/core`), `tryAllocate()` (dry run, must not mutate), `allocateWith(signer, ...)` (calls `signer.signAllocation({ verifier, message })`, then recovers and checks the signer), `verify()`, `tamper(kind)` (verifies a modified copy), `importXml()`, `report()`.

Contract details the UI relies on:

- Rejections are `{ ok: false, code, plain }`; `plain` is shown verbatim, `code` as a pill.
- `AllocateResult.note === "duplicate_ignored"` for an identical replay (ledger unchanged).
- `VerifyReport.summary` has no verdict word; the UI prints Verified / Rejected itself. `limits` is the verbatim SPEC section 8 text.
- `ImportResult.summary` (`added` / `unchanged` / `conflicts`) is optional.
- `mock-rules.ts`, `mock-import.ts`, `fixtures.ts`, `sample-pain001.ts` are mock-only and can be deleted with `mock.ts` (the Import dialog's "Use sample" imports `SAMPLE_PAIN001`; keep or replace that file).

Wallet code is in `src/wallet/signer.ts` (`injectedSigner`, `demoSigner`, `probeWallet`, `ensureQieChain`). The demo signer is only offered when `session.mode === "local-fixture"`.
