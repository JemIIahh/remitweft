/**
 * The notes a verifier check carries beside its result (`check.notes`): things a reader should know
 * that are neither a pass nor a fail, such as a paying wallet that is a contract. An older verifier
 * has none, and whatever is not a non-empty sentence is left out.
 */
export function checkNotes(check: object): string[] {
  const notes = (check as { notes?: unknown }).notes;
  if (!Array.isArray(notes)) return [];
  return notes.filter((note): note is string => typeof note === "string" && note.trim() !== "").map((note) => note.trim());
}
