// What an import did, as the import window says it. Pure, so that the window is only markup.

/** An invoice in the file that was not added, and why, under the engine's code for it. */
export interface ImportConflict {
  code: string;
  plain: string;
}

export interface ImportSummaryLike {
  added: number;
  unchanged: number;
  /** names, or whole sentences, of the invoices left out */
  conflicts: string[];
  /** the same, one sentence each with a stable code: used when present */
  conflictDetails?: ImportConflict[];
}

/**
 * Each invoice that was left out, with its code. The engine's own sentences are used as they are.
 * Where it only names the invoices, each gets the engine's per-invoice shape: "X was not imported: ...".
 */
export function importConflicts(summary: ImportSummaryLike | undefined): ImportConflict[] {
  if (!summary) return [];
  if (summary.conflictDetails) return summary.conflictDetails;
  return summary.conflicts.map((c) => ({
    code: "instruction_conflict",
    plain: c.includes(" ") ? c : `${c} was not imported: it is already on this ledger with different content. Change its id to import a corrected invoice.`,
  }));
}

/** The one line under the file's name: how many were added, how many were already there. */
export function importLine(summary: ImportSummaryLike | undefined): string {
  if (!summary) return "Imported.";
  const none = importConflicts(summary).length === 0;
  return `${summary.added} added, ${summary.unchanged} already on the ledger (unchanged).${none ? " Importing the same file again changes nothing." : ""}`;
}
