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

export function parseReportFile(text: string): ParsedReport {
  let value: unknown;
  try {
    value = JSON.parse(text);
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
    const value: unknown = JSON.parse(text);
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
