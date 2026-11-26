import { describe, expect, it } from "vitest";
import { boardCells, boardModel, type BoardGeometry } from "../components/board/boardModel";
import { currentHref } from "../components/shell/nav";
import { tickerItems } from "../components/landing/Ticker";
import { stageCopy, stageStatuses } from "../components/landing/heroStory";
import { engine } from "../engine";
import { demoSigner } from "../wallet/signer";
import { STEPS } from "./steps";
import { stepMessage } from "./story";

const facts = async (id: "S1" | "S4" | "S6") => {
  const session = await engine.open(id);
  return { session, view: session.view() };
};

describe("stepMessage", () => {
  it("step 1 says what was received and what is still owed, and calls it unresolved", async () => {
    const { view } = await facts("S1");
    const m = stepMessage("inspect-transfer", { view, rejection: null, report: null });
    expect(m.head).toBe("50.00 received. 50.00 still owed.");
    expect(m.body).toContain("Unresolved");
    expect(m.body).toContain("fits 2 invoices");
    expect(m.tone).toBe("hint");
  });
  it("step 2 turns to the refusal once the rules have refused", async () => {
    const { view } = await facts("S1");
    expect(stepMessage("double-assign", { view, rejection: null, report: null }).tone).toBe("plain");
    const refused = stepMessage("double-assign", { view, rejection: { code: "event_overallocated", plain: "Too much." }, report: null });
    expect(refused).toMatchObject({ head: "Refused.", body: "Too much.", code: "event_overallocated", tone: "bad" });
  });
  it("step 3 says the invoice is settled by a signature, never by the chain", async () => {
    const { session, view } = await facts("S1");
    expect(stepMessage("sign-a", { view, rejection: null, report: null }).head).toBe("Who says it was INV-A?");
    const a = view.invoices[0]!;
    const r = await session.allocateWith(demoSigner(), a.invoiceKey, view.events[0]!.eventKey, a.amount);
    expect(r.ok).toBe(true);
    const m = stepMessage("sign-a", { view: session.view(), rejection: null, report: null });
    expect(m.head).toBe("INV-A is settled.");
    expect(m.body).toContain("SIGNER");
    expect(m.body).toContain("INV-B");
  });
  it("step 4 says zero signatures", async () => {
    const { view } = await facts("S4");
    expect(stepMessage("inspect-p", { view, rejection: null, report: null }).head).toBe("INV-P: settled, zero signatures.");
  });
  it("step 5 names the check that caught a tampered copy", async () => {
    const { session, view } = await facts("S6");
    expect(stepMessage("tamper", { view, rejection: null, report: await session.verify() }).head).toBe("Change one thing.");
    const caught = stepMessage("tamper", { view, rejection: null, report: await session.tamper("amount") });
    expect(caught.head).toBe("Caught.");
    expect(caught.code).toBeTruthy();
  });
  it("every step has a dock name of two or three words and both halves of a headline", () => {
    expect(STEPS).toHaveLength(6);
    for (const step of STEPS) {
      expect(step.dock.split(" ").length).toBeLessThanOrEqual(3);
      expect(step.title.endsWith(".")).toBe(true);
      expect(step.muted.endsWith(".")).toBe(true);
    }
  });
});

describe("boardCells", () => {
  const geometry: BoardGeometry = { cols: [{ x: 300, top: 150 }, { x: 540, top: 150 }], rows: [{ y: 240, from: 220 }, { y: 380, from: 220 }], right: 700, bottom: 460, fringe: 30 };

  it("shows hints where a payment fits, and they are not evidence", async () => {
    const { view } = await facts("S1");
    expect(boardCells(view, null)).toEqual([[{ state: "hint" }, { state: "hint" }]]);
  });
  it("lights a signed crossing periwinkle, and marks a refused one", async () => {
    const { view } = await facts("S6");
    const a = view.invoices[0]!;
    const b = view.invoices[1]!;
    const ev = view.events[0]!;
    const cells = boardCells(view, { invoiceKey: b.invoiceKey, eventKey: ev.eventKey });
    expect(cells[0]?.[0]).toMatchObject({ state: "lit", ink: "peri", fill: 1 });
    expect(cells[0]?.[1]).toEqual({ state: "reject" });
    expect(a.status).toBe("settled");
  });
  it("lights a referenced crossing jade and fills it by how much of the invoice it covers", async () => {
    const { view } = await facts("S4");
    const cells = boardCells(view, null);
    expect(cells[0]?.[0]).toMatchObject({ state: "lit", ink: "jade", fill: 0.5 });
    expect(cells[1]?.[0]).toMatchObject({ state: "lit", ink: "jade", fill: 0.5 });
    expect(cells[0]?.[1]).toEqual({ state: "plain" });
    const model = boardModel(geometry, 3, view, cells, null, 1e6);
    expect(model.warps).toHaveLength(2);
    expect(model.wefts).toHaveLength(2);
    expect(model.crossings.filter((c) => c.state === "lit")).toHaveLength(2);
    expect(model.warps[0]).toMatchObject({ at: 100, from: 50 });
  });
  it("grows a patch that has just been accepted", async () => {
    const { view } = await facts("S6");
    const a = view.invoices[0]!;
    const ev = view.events[0]!;
    const flash = { invoiceKey: a.invoiceKey, eventKey: ev.eventKey, kind: "accept" as const, at: 10 };
    const cells = boardCells(view, null);
    const early = boardModel(geometry, 3, view, cells, flash, 10.1).crossings[0]!;
    const late = boardModel(geometry, 3, view, cells, flash, 20).crossings[0]!;
    expect(early.fill).toBeLessThan(late.fill ?? 0);
    expect(late.fill).toBe(1);
    expect(late.glow).toBe(0);
  });
});

describe("the landing's words", () => {
  it("the hero's statuses follow the engine's rules", () => {
    expect(stageStatuses("paid", "A")).toEqual(["outstanding", "outstanding"]);
    expect(stageStatuses("unresolved", "A")).toEqual(["unresolved", "unresolved"]);
    expect(stageStatuses("signed", "B")).toEqual(["outstanding", "settled"]);
    expect(stageStatuses("signed", "both")).toEqual(["settled", "outstanding"]);
  });
  it("signing for both is a refusal with the engine's code", () => {
    expect(stageCopy("signed", "both")).toMatchObject({ head: "Refused.", code: "event_overallocated" });
    expect(stageCopy("unresolved", "A").head).toBe("50.00 received. 50.00 still owed. Which invoice?");
  });
  it("the ticker says the anchor is not deployed until it is, and never names the gateway as used", () => {
    const quiet = tickerItems(null);
    expect(quiet.find((i) => i.label === "Anchor")?.value).toBe("not deployed yet");
    expect(tickerItems("0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b").find((i) => i.label === "Anchor")?.value).toMatch(/^0x5E1F0a…/i);
    expect(quiet.find((i) => /gateway/i.test(i.label))?.value).toBe("Not used, never claimed");
    expect(quiet.find((i) => i.label === "Demo data")?.value).toBe("Local fixture");
  });
});

describe("currentHref", () => {
  it("marks the page you are on", () => {
    expect(currentHref("/app/demo")).toBe("/app/demo");
    expect(currentHref("/app/verify/")).toBe("/app/verify");
    expect(currentHref("/app/how-it-works")).toBe("/app/how-it-works");
    expect(currentHref("/app/nowhere")).toBeUndefined();
  });
});
