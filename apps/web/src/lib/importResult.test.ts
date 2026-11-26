import { describe, expect, it } from "vitest";
import { importConflicts, importLine } from "./importResult";

describe("what the import window says an import did", () => {
  it("uses the engine's own sentence and code for each invoice left out", () => {
    const details = [
      { code: "duplicate_uetr", plain: "INV-7 was not imported: it uses the payment reference (UETR) of another invoice already on this ledger." },
      { code: "instruction_conflict", plain: "INV-3 was not imported: it is already on this ledger with different content." },
    ];
    const summary = { added: 1, unchanged: 2, conflicts: ["INV-7", "INV-3"], conflictDetails: details };
    expect(importConflicts(summary)).toEqual(details);
    expect(importLine(summary)).toBe("1 added, 2 already on the ledger (unchanged).");
  });

  it("where the engine only names them, says the same thing in the same shape", () => {
    expect(importConflicts({ added: 0, unchanged: 0, conflicts: ["INV-3"] })).toEqual([
      { code: "instruction_conflict", plain: "INV-3 was not imported: it is already on this ledger with different content. Change its id to import a corrected invoice." },
    ]);
    // a whole sentence is left as it is
    expect(importConflicts({ added: 0, unchanged: 0, conflicts: ["INV-3 was left out."] })[0]?.plain).toBe("INV-3 was left out.");
  });

  it("says that importing again changes nothing only when nothing was left out", () => {
    expect(importLine({ added: 2, unchanged: 0, conflicts: [] })).toBe("2 added, 0 already on the ledger (unchanged). Importing the same file again changes nothing.");
    expect(importLine(undefined)).toBe("Imported.");
    expect(importConflicts(undefined)).toEqual([]);
  });
});
