# @remitweft/web

Static Vite + React + TypeScript app. No backend: everything runs in the browser. The pages and the drawing are the design layer (`src/components`, `src/pages`, `src/art`, `src/styles`, `src/state`, `src/judge`, `src/lib`); the functional layer is `src/engine`, `src/wallet` and `src/workspace`.

```
pnpm --filter @remitweft/web dev        # http://localhost:5173
pnpm --filter @remitweft/web build      # tsc --noEmit + vite build -> dist/, then check:dist
pnpm --filter @remitweft/web check:dist # fails if dist/ holds the development preview or test support
pnpm --filter @remitweft/web test       # vitest: tokens and contrast, the cloth, verdict logic, the judge path's words, engine adapter, messages, live workspace (fake wallet + chain), wallet, formatting
pnpm --filter @remitweft/web typecheck
```

## Routes

| Path | What it is |
|---|---|
| `/` | Landing: headline, the interactive woven hero (five stage chips, a what-if for the signer), the three kinds of fact, the calldata reference, a real verifier run, the limits |
| `/app/demo` | The judge path: six steps (`#step-1` … `#step-6` deep-link a step). The last one saves the pair, `report.json` and `chain.json` (`session.chainFixtureText()`), and prints the one command that checks them |
| `/app/board` | The ledger board on its own, with any fixture scenario |
| `/app/ledger` | Your ledger, live on QIE mainnet, drawn from `useWorkspace()`: connect, create, import, bind the paying wallet, pay, add a transfer by hash, sign, withdraw, build, anchor, verify, download |
| `/app/verify` | Verify a report: drop a `report.json` (with its `chain.json`, for a local fixture), or pick a bundled fixture (`?fixture=s3-signed` opens one) |
| `/app/how-it-works`, `/app/evidence` | Short, visual explanations |

Every unknown path is rewritten to `index.html` (`vercel.json`), and the app is built for a site root (`base: "/"`).

## Configuration

- `VITE_ANCHOR_ADDRESS` and `VITE_RPC_URLS`: see "Configuration (build time)" below. Until a ReportAnchor is pinned or configured, every place that names the anchor says "not deployed yet" (`src/lib/anchor.ts`, which asks `src/engine/anchor.ts`).

- The command line the pages print is behind one constant, `CLI_PUBLISHED` in `src/lib/copy.ts`: `pnpm verify …` from a clone of the repository until the package is published, `npx remitweft-verify …` after.

## How it is put together

- `src/styles/app.css`: Tailwind v4 with the tokens in `@theme` (near-black ground, bone type, one accent: jade). `src/styles/tokens.ts` holds the same values; `tokens.test.ts` keeps the two in step and checks every text pairing against WCAG AA.
- Evidence colours mean one thing each, everywhere, and always come with an icon and the word: CHAIN jade, SIGNER periwinkle, IMPORTED bone-grey, a hint amber, a refusal red. `.on-paper` (the one light card on a page) turns them deep enough to read on paper.
- `src/art/`: the woven cloth, drawn in code and dithered (`dither.ts`, `weave.ts`), and what it shows where (`scenes.ts`). `components/WeaveCanvas.tsx` plays it at 24 fps while on screen, and draws one settled frame under `prefers-reduced-motion`.
- `src/components/board/`: the ledger board. Buttons for invoices, transfers and crossings on top; the cloth on a canvas behind them, built from the real `LedgerView` (`boardModel.ts`).
- `src/components/shell/`: the app's frame: sidebar (collapsible to a rail, `⌘B`), top bar with the mode pill (LOCAL FIXTURE / MAINNET), "Import pain.001" and the wallet.
- `src/components/ui.tsx`: buttons, chips, labels, cards, dialogs, empty and error states. Pages take their parts from here.
- `src/state/useLedger.ts`: one fixture ledger and everything a page does with it (the judge path and the free board).
- `src/components/live/`: the live ledger. `LiveLedger.tsx` draws a `Workspace` and nothing else: every closed button prints its gate's sentence, the one light card says the next step (`nextStep.ts`, tested on the real controller), the confirm sheets print the workspace's own quote lines (`dialogs.tsx`), and the work in flight shows its phases in a panel pinned to the foot of the screen (`OperationDock.tsx`).
- `src/components/live/dialogs.tsx`: the confirm sheets (pay, bind, anchor). Each shows the account the wallet reports at that moment, quotes again and asks to be read again when the wallet's account or network changes under it, hands its quote back to the action, and keeps a refusal that came back before anything ran (`quote_stale`) on the sheet.
- `src/components/live/LedgerBoundary.tsx`: around the ledger page. A stored record the page cannot draw becomes a sentence and "Reset this ledger", never a blank page.
- `src/lib/verify.ts`: what the pages say about a verifier run (verdict, counts, the two headline attacks by their codes, the terminal's lines).

### Looking at the live ledger without a wallet (development only)

`/app/ledger?preview=fake` runs the REAL workspace controller on the functional layer's fake wallet and fake chain (`src/workspace/fake-qie.ts`), under a "Dev preview" banner. Options are listed at the top of `src/components/live/PreviewLedger.tsx` (`&anchor=none`, `&wallet=none`, `&net=wrong`, `&bound=here|elsewhere`, `&trust=pinned`, `&decline=connect|send|sign`, `&slow=700`, `&draft=broken`, `&malformed=1`, `&stale=1`, and `&displaced=cap` for the one state the page cannot be driven into, a signature over a cap). The banner's two buttons switch the fake wallet's account or network under the open page, as a wallet extension would, which is how a confirm sheet is seen quoting again. A signature displaced by a chain reference is reached for real, through the page's own controls: the fake chain holds a payment (`PREVIEW_REFERENCED_TX`) that carries a reference to an invoice the ledger does not hold; add it by hash, sign it to another invoice, then import a pain.001 whose invoice has `PREVIEW_REFERENCED_UETR`. It is imported only behind `import.meta.env.DEV`: a build contains neither that file nor the test support it uses, and the URL parameter does nothing there. `scripts/check-dist.mjs` runs after every build and fails if `dist/` holds any of five marker strings (`scripts/dist-guard.mjs`: two from `fake-qie.ts`, two from the preview, and the page's reading of `?preview=`); `src/lib/distGuard.test.ts` keeps those markers true to the source.

`.shots/` is git-ignored.

## The functional layer

| Folder | What it is |
| --- | --- |
| `src/engine` | `EngineApi`: the SPEC section 9 scenarios, `verifyReport` / `verifyReportText` for any report, `fixtures()`, the trusted anchor, the plain-sentence tables. |
| `src/wallet` | EIP-1193: connect, sign an allocation, send a transaction, wait for 2 confirmations. |
| `src/workspace` | The headless "Your ledger" workspace: `useWorkspace()` returns `{ state, actions }`. |

The pages talk to the engine only through `src/engine/api.ts`, and to the live ledger only through `src/workspace/api.ts`.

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

A judge-path (local-fixture) session also offers `session.chainFixtureText()`: its recorded chain as the exact JSON the verifier accepts (`remitweft-verify --fixture`, `verifyReportText(..., { chainFixtureText })`), with the registry it trusts, the simulated anchor of the CURRENT report and the simulated payer bindings. Download it next to `session.report()`: without that file a local-fixture report can't be verified by anyone. A mainnet session returns `null` (a live chain has no file).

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
