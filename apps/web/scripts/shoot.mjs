#!/usr/bin/env node
// Screenshots of the app's pages, for looking at padding and alignment by eye. Development only.
//
//   node scripts/shoot.mjs http://127.0.0.1:5417 [only]        (from apps/web; the dev server must be running)
//
// Writes .shots/app/{page}-{1440,390}.png (whole pages) and {page}-{width}-fold.png (the first
// screen), and fails if a page scrolls sideways or logs an error. Motion is reduced, so every
// page is caught in its settled state.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const BASE = process.argv[2] ?? "http://127.0.0.1:5417";
const ONLY = process.argv[3] ?? "";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../.shots/app");
mkdirSync(OUT, { recursive: true });

/** Each page: where it is, and what must be on screen before it is caught. */
const PAGES = [
  { name: "landing", path: "/", ready: '[data-testid="hero-board"]', parts: ['[data-testid="hero-board"]', '[data-testid="fact-blocks"]', '[data-testid="verify-terminal"]'] },
  { name: "demo", path: "/app/demo", ready: '[data-testid="ledger-board"]', parts: ['section:has(> [data-testid="ledger-board"])', '[data-testid="step-card"]', '[data-testid="stats"]', '[data-testid="verify-checks"]'] },
  { name: "board", path: "/app/board", ready: '[data-testid="ledger-board"]' },
  { name: "ledger", path: "/app/ledger", ready: "h1" },
  { name: "verify", path: "/app/verify", ready: "h1" },
  { name: "how-it-works", path: "/app/how-it-works", ready: "h1" },
  { name: "evidence", path: "/app/evidence", ready: "h1" },
  { name: "not-found", path: "/app/nowhere", ready: "main" },
];
/** States a still page never shows: each opens a page, does something, and is caught as {name}-{width}. */
const STATES = [
  {
    name: "demo-drawer",
    path: "/app/demo",
    ready: '[data-testid="ledger-board"]',
    act: async (page) => {
      await page.click('[data-testid="step-cta"]');
      await page.waitForSelector("dialog.drawer[open]");
    },
  },
  {
    name: "demo-sign",
    path: "/app/demo",
    ready: '[data-testid="ledger-board"]',
    act: async (page) => {
      await page.click('[data-testid="step-3"]');
      await page.waitForSelector('[data-testid="demo-page"][data-step="3"]');
      await page.waitForSelector('[data-testid="step-cta"]:not([disabled])');
      await page.click('[data-testid="step-cta"]');
      await page.waitForSelector("dialog.window[open]");
    },
  },
  {
    name: "demo-signed",
    path: "/app/demo",
    ready: '[data-testid="ledger-board"]',
    full: true,
    act: async (page) => {
      await page.click('[data-testid="step-4"]');
      await page.waitForSelector('[data-testid="demo-page"][data-step="4"]');
      await page.waitForSelector('[data-testid="crossing"][data-kind="allocated"]');
    },
  },
  {
    name: "demo-invalid",
    path: "/app/demo",
    ready: '[data-testid="ledger-board"]',
    full: true,
    act: async (page) => {
      await page.click('[data-testid="step-5"]');
      await page.waitForSelector('[data-testid="demo-page"][data-step="5"]');
      await page.waitForSelector('[data-testid="tamper-amount"]:not([disabled])');
      await page.click('[data-testid="tamper-amount"]');
      await page.waitForSelector('[data-testid="verdict"][data-verdict="invalid"]');
    },
  },
];
const SIZES = [
  { w: 1440, h: 900 },
  { w: 390, h: 844 },
];

const browser = await chromium.launch({ headless: true, ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}) });
const problems = [];

for (const p of PAGES) {
  for (const size of SIZES) {
    const name = `${p.name}-${size.w}`;
    if (ONLY && !name.includes(ONLY)) continue;
    const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("console", (m) => m.type() === "error" && problems.push(`${name}: console error: ${m.text()}`));
    page.on("pageerror", (e) => problems.push(`${name}: page error: ${e.message}`));
    await page.goto(`${BASE}${p.path}`, { waitUntil: "networkidle" });
    await page.waitForSelector(p.ready, { timeout: 15000 }).catch(() => problems.push(`${name}: never showed ${p.ready}`));
    await page.evaluate(() => document.fonts.ready);
    // walk down the page and back, so that what waits to be seen (a verifier run) has been seen
    await page.evaluate(async () => {
      for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(900);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) problems.push(`${name}: the page scrolls sideways by ${wide}px`);
    await page.screenshot({ path: resolve(OUT, `${name}-fold.png`) });
    await page.screenshot({ path: resolve(OUT, `${name}.png`), fullPage: true });
    // closer looks at the parts that matter most, when asked for (PARTS=1)
    if (process.env.PARTS) {
      for (const [i, sel] of (p.parts ?? []).entries()) {
        const part = page.locator(sel).first();
        if ((await part.count()) > 0) await part.screenshot({ path: resolve(OUT, `${name}-part${i + 1}.png`) });
      }
    }
    console.log(`shot ${name}`);
    await context.close();
  }
}

for (const s of STATES) {
  for (const size of SIZES) {
    const name = `${s.name}-${size.w}`;
    if (ONLY && !name.includes(ONLY)) continue;
    const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("console", (m) => m.type() === "error" && problems.push(`${name}: console error: ${m.text()}`));
    page.on("pageerror", (e) => problems.push(`${name}: page error: ${e.message}`));
    try {
      await page.goto(`${BASE}${s.path}`, { waitUntil: "networkidle" });
      await page.waitForSelector(s.ready, { timeout: 15000 });
      await page.evaluate(() => document.fonts.ready);
      await s.act(page);
      await page.waitForTimeout(700);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 0) problems.push(`${name}: the page scrolls sideways by ${wide}px`);
      await page.screenshot({ path: resolve(OUT, `${name}.png`), fullPage: s.full === true });
      console.log(`shot ${name}`);
    } catch (e) {
      problems.push(`${name}: ${e.message.split("\n")[0]}`);
    }
    await context.close();
  }
}

// The family: the reference app's own phone screen (FAMILY=/path/to/its.png) beside ours, at phone size.
if (process.env.FAMILY && !ONLY) {
  const { readFileSync } = await import("node:fs");
  const b64 = (path) => readFileSync(path).toString("base64");
  const context = await browser.newContext({ viewport: { width: 3 * 390 + 4 * 32, height: 400 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const cells = [
    ["The reference", process.env.FAMILY],
    ["RemitWeft, judge path", resolve(OUT, "demo-390-fold.png")],
    ["RemitWeft, landing", resolve(OUT, "landing-390-fold.png")],
  ]
    .map(([name, path]) => `<figure><figcaption>${name}</figcaption><img src="data:image/png;base64,${b64(path)}"></figure>`)
    .join("");
  await page.setContent(
    `<body style="margin:0;padding:32px;background:#1c1c1c;font:600 16px/24px system-ui;display:grid;grid-template-columns:repeat(3,390px);gap:32px;align-items:start">
      <style>figure{margin:0}figcaption{color:#fff;padding-bottom:12px}img{display:block;width:390px;height:844px;object-fit:cover;object-position:top;border-radius:24px}</style>${cells}</body>`,
    { waitUntil: "load" },
  );
  await page.screenshot({ path: resolve(OUT, "family-phone.png"), fullPage: true });
  console.log("sheet family-phone");
  await context.close();
}

await browser.close();
if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("\nno sideways scroll, no console errors");
