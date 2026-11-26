import { describe, expect, it } from "vitest";
import { checkNotes } from "./checkNotes";

describe("a check's notes", () => {
  it("are the verifier's own sentences, in its order", () => {
    expect(checkNotes({ status: "pass", notes: ["The paying wallet is a contract.", " It bound itself by a call. "] })).toEqual(["The paying wallet is a contract.", "It bound itself by a call."]);
  });
  it("are none for an older verifier, and none for anything that is not a sentence", () => {
    expect(checkNotes({ status: "pass" })).toEqual([]);
    expect(checkNotes({ notes: "one string" })).toEqual([]);
    expect(checkNotes({ notes: [null, "", "  ", 3, { text: "x" }] })).toEqual([]);
  });
});
