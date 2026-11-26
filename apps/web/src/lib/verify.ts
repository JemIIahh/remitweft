// What the pages need to say about a verifier run, worked out from the report the engine returns.
// The engine's report is read loosely here on purpose: an older engine says `ok` and gives the
// limits as two sentences, a newer one says `verdict` and gives them as lists, and a check that
// could not be carried out is "unknown". Either one reads correctly.

import type { VerifyCheck, VerifyReport } from "../engine";
import { CLI_RUNNER } from "./copy";

export type Verdict = "valid" | "invalid" | "undetermined";
export type CheckStatus = "pass" | "fail" | "skip" | "unknown";

type LooseReport = Pick<VerifyReport, "ok" | "checks"> & { verdict?: string };

export const checkStatus = (c: Pick<VerifyCheck, "status">): CheckStatus => {
  const s = c.status as string;
  return s === "pass" || s === "fail" || s === "skip" ? s : "unknown";
};

/**
 * The verdict of a run: invalid if any check failed; valid only if the engine says so and nothing
 * was left unknown; otherwise undetermined. A report is never called valid on a guess.
 */
export function verdictOf(report: LooseReport): Verdict {
  const statuses = report.checks.map(checkStatus);
  if (report.verdict === "invalid" || statuses.includes("fail")) return "invalid";
  if (report.verdict === "undetermined" || statuses.includes("unknown")) return "undetermined";
  if (report.verdict === "valid" || report.ok) return "valid";
  return "undetermined";
}

/** Every machine code the failed (or undecided) checks of a run found, without repeats. */
export function failedCodes(report: Pick<VerifyReport, "checks">): string[] {
  const out = new Set<string>();
  for (const c of report.checks) {
    const status = checkStatus(c);
    if (status !== "fail" && status !== "unknown") continue;
    if (c.code) out.add(c.code);
    for (const code of (c as { codes?: string[] }).codes ?? []) out.add(code);
  }
  return [...out];
}

/**
 * The two attacks the verifier exists to stop, by the code it gives each: a report that names a
 * registry of its own, and payments counted from a wallet that never bound itself to the ledger.
 */
export const HEADLINE_ATTACKS: Record<string, { title: string; text: string }> = {
  wrong_verifier: {
    title: "A registry of its own.",
    text: "The report names a ReportAnchor that is not the one this verifier trusts. It may be anchored there, signed for it, consistent in every line: nothing is read from an address a report merely names.",
  },
  payer_not_bound: {
    title: "A wallet that never bound itself.",
    text: "A paying wallet in the report is not bound to this ledger on the registry. A wallet serves exactly one ledger, by its own transaction, so its transfers cannot be counted here.",
  },
};

export const VERDICT_WORD: Record<Verdict, string> = { valid: "Valid", invalid: "Invalid", undetermined: "Undetermined" };

export interface CheckCounts {
  pass: number;
  fail: number;
  skip: number;
  unknown: number;
}

export function countChecks(checks: ReadonlyArray<Pick<VerifyCheck, "status">>): CheckCounts {
  const counts: CheckCounts = { pass: 0, fail: 0, skip: 0, unknown: 0 };
  for (const c of checks) counts[checkStatus(c)] += 1;
  return counts;
}

/** One side of the limits, as lines: a list stays a list, a sentence is split at its clauses. */
export function limitLines(text: string | readonly string[] | undefined): string[] {
  if (text === undefined) return [];
  if (typeof text !== "string") return [...text];
  return text
    .replace(/\.\s*$/, "")
    .split(/;\s+|,\s+(?:and\s+)?(?=(?:the|each|that)\b)/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const WORD: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", skip: "SKIP", unknown: "????" };

export interface TerminalLine {
  tone: "prompt" | "banner" | "dim" | "pass" | "fail" | "warn" | "plain" | "verdict-valid" | "verdict-invalid" | "verdict-undetermined";
  /** the status word at the head of a check's line, set apart so that it can take its colour */
  word?: string;
  text: string;
}

const short = (hash: string | null | undefined) => (hash ? `${hash.slice(0, 18)}…${hash.slice(-6)}` : "(not computed)");

/**
 * A verifier run as the command line prints it: the banner for a fixture, the report's hash and
 * mode, one line a check, and the verdict last. Built from a real run, never written by hand.
 */
export function terminalLines(report: Pick<VerifyReport, "ok" | "checks" | "mode"> & { verdict?: string; reportHash?: string | null }, file = "./report.json"): TerminalLine[] {
  // A local fixture is checked against the recorded chain file that goes with it.
  const out: TerminalLine[] = [{ tone: "prompt", text: `${CLI_RUNNER} ${file}${report.mode === "local-fixture" ? " --fixture ./chain.json" : ""}` }];
  if (report.mode === "local-fixture") out.push({ tone: "banner", text: "LOCAL FIXTURE: chain facts below come from a recorded file, not QIE mainnet." });
  out.push({ tone: "dim", text: `Report hash  ${short(report.reportHash)}` });
  out.push({ tone: "dim", text: `Mode         ${report.mode}` });
  for (const c of report.checks) {
    const status = checkStatus(c);
    const label = c.label ? ` [${c.label}]` : "";
    const code = status === "fail" && c.code ? `  ${c.code}` : "";
    out.push({ tone: status === "pass" ? "pass" : status === "fail" ? "fail" : "warn", word: WORD[status], text: `${c.title}${label}${code}` });
  }
  const verdict = verdictOf(report);
  const failed = report.checks.filter((c) => checkStatus(c) === "fail").length;
  out.push({
    tone: `verdict-${verdict}`,
    text: verdict === "valid" ? "VALID" : verdict === "invalid" ? `INVALID: ${failed} ${failed === 1 ? "check" : "checks"} failed` : "UNDETERMINED: some checks could not be completed",
  });
  return out;
}
