# @remitweft/web

Static Vite + React + TypeScript app. No backend: everything runs in the browser. The pages and the drawing are the design layer (`src/components`, `src/pages`, `src/styles`, `src/state`, `src/judge`, `src/lib`); the functional layer is `src/engine`, `src/wallet` and `src/workspace`.

```
pnpm --filter @remitweft/web dev        # http://localhost:5173
pnpm --filter @remitweft/web build      # tsc --noEmit + vite build -> dist/, then check:dist
pnpm --filter @remitweft/web check:dist # fails if dist/ holds the development preview or test support
pnpm --filter @remitweft/web test       # vitest: tokens and contrast, the board's cells and sizes, verdict logic, the judge path's words, engine adapter, messages, live workspace (fake wallet + chain), wallet, formatting
pnpm --filter @remitweft/web typecheck
```

## Routes

| Path | What it is |
|---|---|
| `/` | Landing: headline, the interactive hero (a small ledger drawn as threads, five stages on a stepper, a what-if for the signer), the three kinds of fact, the calldata reference, a real verifier run, the limits, the pinned facts |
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

- `src/styles/app.css`: Tailwind v4 with the tokens in `@theme`. The look is a black void with a few large, soft glows; glass panels on it (`glass`, `glass-heavy` for the one card a screen is about, `glass-inner` for the panel a card keeps its rows in: the only thing that may sit inside a card); one typeface (Space Grotesk, self-hosted); and white as the only accent, with a white-to-grey primary button. `src/styles/tokens.ts` holds the same values; `tokens.test.ts` keeps the two in step and checks every text pairing against WCAG AA.
- Evidence colours mean one thing each, everywhere, and always come with an icon and the word: CHAIN mint, SIGNER periwinkle, IMPORTED warm grey, a hint amber, a refusal red. They are small and muted, and only ever a dot, a thin edge or a stamp's text: never a fill.
- Capitals are kept for three things: a field's or a row's label, a step's name, and the CHAIN / SIGNER / IMPORTED stamps. Mono is kept for what is copied character by character: a hash, an address, a command.
- `src/components/board/`: the ledger board. Buttons for invoices, transfers and crossings; behind them the threads as thin lines (each crossing draws the piece of each thread that passes through it, so nothing is measured and nothing can drift), and on each crossing a knot that says what ties the two (`Knot.tsx`: a white disc with a soft glow for evidence, ringed in the colour of CHAIN or SIGNER; a dashed amber ring for a hint; a red ring for a refusal). What each crossing shows comes from the real `LedgerView` (`boardCells` in `boardModel.ts`).
- `src/components/shell/`: the app's frame: a bar that floats over the page (the mark, the pages in one pill of glass, the mode pill LOCAL FIXTURE / MAINNET, "Import pain.001" and the wallet), the pinned facts at each page's foot, and below laptop width the pages in a pill that floats at the foot of the screen.
- `src/components/ui.tsx`: buttons, chips, labels, cards and sheets, the stepper (lit dots on a line), rows (label left, value right), empty and error states. Pages take their parts from here.
- `src/state/useLedger.ts`: one fixture ledger and everything a page does with it (the judge path and the free board).
- `src/components/live/`: the live ledger. `LiveLedger.tsx` draws a `Workspace` and nothing else: every closed button prints its gate's sentence, the one heavy card says the next step (`nextStep.ts`, tested on the real controller), the confirm sheets print the workspace's own quote lines (`dialogs.tsx`), and the work in flight shows its phases in a panel pinned to the foot of the screen (`OperationDock.tsx`).
- `src/components/live/useSheet.ts`: what a confirm sheet DOES (`useConfirmSheet`): its quote, kept true to the wallet; whether it changed under the person (`sheetChanged`, worked out from where things stand); the tick; the confirmation that hands the shown quote back; a `quote_stale` refusal answered on the sheet with a fresh quote. `src/components/live/dialogs.tsx` is the markup of the pay, bind and anchor sheets over it, so a restyle touches no behaviour.
- `src/lib/reportFile.ts`: how the Verify page reads dropped files, exactly as the command line does (`readFileText`, `sortDropped`): a report may begin with a byte-order mark and reaches the verifier as the file is; a chain file with one is refused in a sentence. `src/lib/importResult.ts`: what the import window says an import did.
- `src/components/live/SavedState.tsx`: what a ledger put back from storage brings with it: transfers QIE has not confirmed again (`state.unverifiedTransfers`, never drawn as a CHAIN fact), what restoring changed (`draft.notes`), and the step that confirms a typed-in registry (`ledger.anchorConfirmed === false`).
- `src/components/board/`: the ledger board. Its columns tighten before anything is cut off (`boardDensity`), then it scrolls sideways under transfer heads that stay put, with a cue at each edge and the keyboard; past 6 invoices or 8 transfers it opens on what still needs attention (`boardFocus`).
- `src/components/live/LedgerBoundary.tsx`: around the ledger page. A stored record the page cannot draw becomes a sentence and "Reset this ledger", never a blank page.
- `src/lib/verify.ts`: what the pages say about a verifier run (verdict, counts, the two headline attacks by their codes, the terminal's lines).

### Looking at the live ledger without a wallet (development only)

`/app/ledger?preview=fake` runs the REAL workspace controller on the functional layer's fake wallet and fake chain (`src/workspace/fake-qie.ts`), under a "Dev preview" banner. Options are listed at the top of `src/components/live/PreviewLedger.tsx` (`&anchor=none`, `&wallet=none`, `&net=wrong`, `&bound=here|elsewhere`, `&trust=pinned` (a false claim, which the verifier refuses: `trust_source_refused`), `&decline=connect|send|sign`, `&slow=700`, `&draft=broken`, `&malformed=1`, `&store=session` with `&chain=down|slow|differs` (a draft kept in the tab's sessionStorage, so that a reload restores it and its transfers are read again), and `&displaced=cap` for the one state the page cannot be driven into, a signature over a cap). The banner's buttons move the fake wallet to its second account or to another network: "Switch" tells the page as a wallet does, so an open confirm sheet quotes again; "quietly" tells nobody, so the workspace finds out when it reads the wallet before asking it and refuses with `quote_stale`. A signature displaced by a chain reference is reached for real, through the page's own controls: the fake chain holds a payment (`PREVIEW_REFERENCED_TX`) that carries a reference to an invoice the ledger does not hold; add it by hash, sign it to another invoice, then import a pain.001 whose invoice has `PREVIEW_REFERENCED_UETR`. It is imported only behind `import.meta.env.DEV`: a build contains neither that file nor the test support it uses, and the URL parameter does nothing there. `scripts/check-dist.mjs` runs after every build and fails if `dist/` holds any of five marker strings (`scripts/dist-guard.mjs`: two from `fake-qie.ts`, two from the preview, and the page's reading of `?preview=`); `src/lib/distGuard.test.ts` keeps those markers true to the source.

`.shots/` is git-ignored. `node scripts/shoot.mjs http://127.0.0.1:<port>` (with the dev server running) screenshots every page and the judge path's states at 1440 and 390 into `.shots/app/`, and fails on sideways scroll or a console error.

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
- Every action that sends a transaction (`payWithReference`, `payPlain`, `bindPayer`, `anchor`) needs `{ confirmed: true, quote }`: the quote the person was shown (`quotePay()`, `quoteBindPayer()`, `quoteAnchor()`: they carry the sentences, including that QUSDC is REAL, that binding is PERMANENT and which report hash is written), passed back. See "Confirm sheets are bound to what they showed" below.
- `state.operation` has explicit phases: `confirming-in-wallet`, `broadcast`, `waiting-confirmations` (n of 2), `reading-chain`, `verifying`, `done`, `failed`. A finished one stays until `dismissOperation()`.
- Amounts are base-unit strings. IMPORTED data is never shown as verified.

`WorkspaceDebug.tsx` is an unstyled page to click through the flow against a real wallet. It is not mounted anywhere.

### Confirm sheets are bound to what they showed

A quote holds everything its sheet shows (account, ledger, ReportAnchor, recipient, amount, reference, the exact calldata, the chain; for an anchor also the report hash, position and salt) plus an opaque `id`. The action takes the quote back and, before the wallet is asked, compares it with what is true NOW: the wallet's account and chain read fresh from the wallet (not from the page's last snapshot), the ledger, the contract, the recipient, the amount, the reference, and for an anchor the built report. Any difference is `quote_stale` and nothing is sent (the wallet is never asked). A quote also expires when the wallet emits `accountsChanged` or `chainChanged`, works once, and a call without one is `quote_required`. The wallet request itself carries `chainId: "0x7c6"` and is preceded by one more fresh read of account and chain, so a wallet that moved in the last instant refuses it instead of sending elsewhere. The UI's answer to `quote_stale` is to show the sheet again with a new quote.

`anchor` needs a report that was built and shown (`not_built` otherwise: it never builds one on its own), so the hash written on chain is one the person has seen.

### A saved draft is not evidence

The browser's saved draft can be written by anything running on this origin, so it is trusted for nothing:

- Its transfers are NOT put on the ledger when the page opens. The ledger opens with the invoices; each saved transfer is re-read from QIE by its transaction hash and joins the ledger (with the signatures that name it, which are checked again) only when QIE shows the very same transfer. Until then it is listed in `state.unverifiedTransfers` (`checking`, `unreachable`, `not_found`) and counts for nothing: no CHAIN label, no settled invoice, not in a report. A transfer QIE contradicts (`differs`, `rejected`) is discarded from the draft and said so in `state.draft.notes`. `buildReport` re-reads what is still unconfirmed first and waits (`transfers_unverified`) when QIE can't be asked; `recheckSavedTransfers()` does the same on demand.
- A ReportAnchor address the draft names, when nothing is pinned or configured, comes back flagged `anchorTrust: "user-supplied"` with `anchorConfirmed: false`. No transaction targets it, no signature is made for it and nothing is verified against it (`anchor_unconfirmed`) until the person enters the address again (`setAnchorAddress(address)`). A pinned or configured address needs no confirmation, and a draft for another address than the build trusts is still set aside.
- Every field of a saved anchor record (position, both hashes, block number, time) is validated; one that isn't exactly what this build writes is left out and counted in `state.draft.notes`.

### Trusted anchor

`resolveTrustedAnchor()` (`src/engine/anchor.ts`) is the only place that decides which ReportAnchor is believed: `REPORT_ANCHOR` pinned in `@remitweft/core`, else `VITE_ANCHOR_ADDRESS`, else none. A mainnet report is never verified against the address written inside it; with none the verdict is "undetermined". A new ledger anchors to the trusted address and refuses another one. Only when nothing is trusted may an address be typed in, and the ledger is then flagged `anchorTrust: "user-supplied"`. The verification's `trust.source` (the verifier's own `trustSource`, passed on unchanged) says which kind of address was believed: `pinned` (only ever the address compiled into `@remitweft/core`: the verifier throws `TrustSourceError` if anything else is called pinned, and the app shows that as an undetermined result with code `trust_source_refused`, never a pass), `configured` (this site's configuration) or `user-supplied` (typed in by the person: "the registry address was supplied by you, not pinned or configured"); `null` when a recorded chain file named a simulated registry or none was trusted. `trust.pinned`, `trust.simulated` and `trust.localChain` are the verifier's flags: `pinned` is true only for a run on the pinned registry on the live chain and not on a local chain (the word "pinned" is never said otherwise), `simulated` is true for a run on a recorded chain file (a local-fixture report) and `localChain` for a run the caller says read a node on this machine; neither says anything about QIE mainnet. Show a pass with its qualifier unless `pinned`. A check can carry `notes` (sentences that do not change its status: a bound paying wallet that is a contract is only as strong as that contract's own call policy), and `VerifyReport.contractPayers` lists those wallets. Naming a registry other than the one a chain file trusts is undetermined (`trust_conflict`). `trust.basis` is the older name for the same fact, derived from `source` (`pinned`, `supplied` = configured, `user-supplied`, `fixture-declared`, `none`), so the chip and the verifier's check sentence cannot disagree.

### Payer binding

Each paying wallet binds itself to its ledger once, permanently, with `bindPayer(ledgerId)` on the ReportAnchor. `state.payerBindings` holds `unknown | unbound | bound-here | bound-elsewhere` per payer; `buildReport` and `anchor` are refused (`payer_not_bound`) until every payer is `bound-here`. The judge path simulates the binding in its in-memory fixture chain and says so.

### Verifying any report

`engine.verifyReportText(text, { chainFixtureText })` is for a dropped file (duplicate JSON keys are a format failure; a single leading byte-order mark is accepted, as the command line accepts it: the adapter reads the file with the verifier's own strict reader, so the mode, the chain reader, the trust and the verdict can never disagree about what the file says); `engine.verifyReport(object, { chainFixture })` takes a parsed value. Neither throws on garbage. A `mainnet` report is read live from QIE; a `local-fixture` report needs its recorded chain file, and without it the verdict is "undetermined". `engine.fixtures()` lists the bundled `fixtures/local` files (15 reports, each with its chain and the verdict it should get; `contract-payer` is VALID with a note on the payers check).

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

`pnpm --filter @remitweft/web e2e:chain` (not part of `test`). Needs anvil, cast and forge on PATH. It starts anvil (chain id 1990) with MockQUSDC at the pinned QUSDC address and a fresh ReportAnchor (the same setup as `scripts/rehearsal/run.sh`), starts the dev server with `VITE_RPC_URLS` and `VITE_ANCHOR_ADDRESS` pointing at them, and opens `e2e/chain/harness.html` in headless Chromium (`playwright-core`; set `E2E_CHROMIUM=/path/to/chrome` to pick a browser). A small EIP-1193 shim stands in for the wallet and forwards to anvil, which signs for its public dev account. The shim can move the wallet's account and network (announced or silently) and refuses a transaction for another chain or account, as a real wallet does. The runner drives the real workspace actions with their quotes: connect, create ledger, import sample, report refused while the payer is unbound, bind payer, pay with reference (CHAIN), pay plain, sign (SIGNER), a signature displaced by a payment's own reference, anchor refused with no built report, build, anchor, verify VALID, a page reload that re-reads every saved transfer from the chain, and the wallet moving between the sheet and the click for bind and for pay (`quote_stale`, no transaction sent); then the separate `remitweft-verify` program re-checks the browser's report (VALID against the registry named with `--anchor`, which is not pinned, read from a node on this machine: it says so on its last line, `VALID (registry supplied by you, not pinned; local chain)`, and exits 3, never 0; a tampered copy INVALID; another registry `wrong_verifier`). A judge-path session's downloaded report and chain file are re-checked through the same CLI too: VALID with `SIMULATED` on the last line, exit 3. Only public anvil keys and a local node are involved; processes it starts are stopped by exact PID.

## Tests

`pnpm --filter @remitweft/web test` runs vitest with a fake EIP-1193 wallet and a fake QIE chain (`src/workspace/fake-qie.ts`, test support only). Nothing talks to a network and no test moves funds.
