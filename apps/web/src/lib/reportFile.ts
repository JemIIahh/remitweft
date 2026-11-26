// A report.json someone hands the page: read it as data, and say plainly what is wrong with it
// when it is not a RemitWeft report. Nothing here verifies anything.

export interface ReportFacts {
  schema: string;
  mode: string;
  ledgerId: string | null;
  seq: number | null;
  instructions: number;
  events: number;
  references: number;
  allocations: number;
}

export type ParsedReport = { ok: true; report: Record<string, unknown>; facts: ReportFacts } | { ok: false; error: string };

export const REPORT_SCHEMA_NAME = "remitweft.report/v1";
export const MAX_REPORT_BYTES = 5_000_000;

const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/**
 * A file saved by some editors begins with a byte-order mark (code point 0xFEFF), which JSON.parse
 * refuses. The verifier reads such a file, so the page must not call it "not JSON": the mark is
 * dropped before the text is looked at here. (What is handed to the verifier is the file as it is.)
 */
export const withoutBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

export function parseReportFile(text: string): ParsedReport {
  let value: unknown;
  try {
    value = JSON.parse(withoutBom(text));
  } catch {
    return { ok: false, error: "That file is not JSON. A report is the report.json the app or the command line writes." };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, error: "That JSON is not a report: it should be one object." };
  const report = value as Record<string, unknown>;
  if (report.schema !== REPORT_SCHEMA_NAME) {
    return { ok: false, error: `That JSON is not a RemitWeft report: its schema is ${typeof report.schema === "string" ? `"${report.schema.slice(0, 60)}"` : "missing"}, not "${REPORT_SCHEMA_NAME}".` };
  }
  const ledger = typeof report.ledger === "object" && report.ledger !== null ? (report.ledger as Record<string, unknown>) : {};
  const batches = Array.isArray(report.batches) ? report.batches : [];
  return {
    ok: true,
    report,
    facts: {
      schema: REPORT_SCHEMA_NAME,
      mode: typeof report.mode === "string" ? report.mode : "unknown",
      ledgerId: typeof ledger.id === "string" ? ledger.id : null,
      seq: typeof report.seq === "number" ? report.seq : null,
      instructions: batches.reduce((n: number, b) => n + count((b as { instructions?: unknown } | null)?.instructions), 0),
      events: count(report.events),
      references: count(report.references),
      allocations: count(report.allocations),
    },
  };
}

/** The schema of the recorded chain that goes with a local-fixture report (`<name>.chain.json`). */
export const CHAIN_FIXTURE_SCHEMA = "remitweft.chain-fixture/v1";

/**
 * What a dropped file is, so that a report and its chain file can be dropped together in any
 * order: by what it says it is, and failing that by its name. Anything else is handed to the
 * verifier as a report, which says exactly what is wrong with it.
 */
export function classifyFile(name: string, text: string): "report" | "chain" | "other" {
  try {
    const value: unknown = JSON.parse(withoutBom(text));
    if (typeof value === "object" && value !== null) {
      const schema = (value as { schema?: unknown }).schema;
      if (schema === CHAIN_FIXTURE_SCHEMA) return "chain";
      if (schema === REPORT_SCHEMA_NAME) return "report";
    }
  } catch {
    /* not JSON: its name is all there is to go by */
  }
  return /\.chain\.json$/i.test(name) ? "chain" : "other";
}

/**
 * The chain file that goes with a session's report, as text, where the session has one: a
 * local-fixture ledger records the chain it was checked against. Null for a mainnet session (a
 * live chain has no file) and for an engine that cannot give one. Never throws.
 */
export function chainFileOf(session: { chainFixtureText?: (() => string | null) | undefined } | null | undefined): string | null {
  if (!session || typeof session.chainFixtureText !== "function") return null;
  try {
    const text = session.chainFixtureText();
    return typeof text === "string" && text.trim() !== "" ? text : null;
  } catch {
    return null;
  }
}

export type PairFile = "report.json" | "chain.json";

/**
 * What to say after one file of a fixture's pair is saved. The chain file records the anchor of
 * the report as it stood, so a report saved before a change and a chain file saved after it do
 * not go together: say so, and say which one to save again.
 */
export function pairSavedNote(savedNow: PairFile, other: { saved: boolean; stale: boolean }): string {
  const twin: PairFile = savedNow === "report.json" ? "chain.json" : "report.json";
  if (!other.saved) return `Saved ${savedNow}. Save ${twin} too: the command reads both.`;
  if (other.stale) return `Saved ${savedNow}. The ledger changed since ${twin} was saved: save that again, so the two match.`;
  return `Saved ${savedNow}. With ${twin}, that is the pair the command reads.`;
}
