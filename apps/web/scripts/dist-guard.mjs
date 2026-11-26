// What a production build must never contain: the development-only preview of the live ledger
// and the functional layer's test support it runs on. Used by scripts/check-dist.mjs (after every
// build) and by src/lib/distGuard.test.ts (which makes sure each marker still exists in the
// source it stands for, so that this guard cannot go quiet by itself).

export const FORBIDDEN = [
  { marker: "fake wallet:", from: "src/workspace/fake-qie.ts", why: "the fake wallet and fake chain (test support)" },
  { marker: "hideForPolls", from: "src/workspace/fake-qie.ts", why: "the fake chain's knobs (test support)" },
  { marker: "Dev preview", from: "src/components/live/PreviewLedger.tsx", why: "the development preview's banner" },
  { marker: "Preview wallet", from: "src/components/live/PreviewLedger.tsx", why: "the development preview's fake wallet" },
  { marker: 'get("preview")', from: "src/pages/Ledger.tsx", why: "the page reading the ?preview= parameter" },
];

/** Every forbidden marker found in `files` ({ path, text }), as { marker, path, why }. */
export function findForbidden(files) {
  const found = [];
  for (const { path, text } of files) {
    for (const { marker, why } of FORBIDDEN) if (text.includes(marker)) found.push({ marker, path, why });
  }
  return found;
}
