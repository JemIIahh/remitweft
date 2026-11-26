import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { engine } from "../engine";
import type { Hex32 } from "@remitweft/core";
import type { AllocateResult, LedgerView, ScenarioId, Session, SessionInfo, TamperKind, VerifyReport } from "../engine";
import { demoSigner } from "../wallet/signer";
import { STEPS } from "../judge/steps";
import { artNow, prefersReducedMotion } from "../components/WeaveCanvas";
import { chainFileOf, pairSavedNote, type PairFile } from "../lib/reportFile";

export type DrawerTarget =
  | { kind: "invoice"; invoiceKey: string }
  | { kind: "event"; eventKey: string }
  | { kind: "pair"; invoiceKey: string; eventKey: string };

export interface TraceLine {
  tone: "ok" | "bad" | "info";
  text: string;
  code?: string;
}

export interface Flash {
  invoiceKey: string;
  eventKey: string;
  kind: "reject" | "accept";
  n: number;
  /** when it happened, on the art's clock: the board's cloth animates from here */
  at: number;
}

export interface Rejection {
  invoiceKey: string;
  eventKey: string;
  code: string;
  plain: string;
}

export interface Toast {
  id: number;
  tone: "ok" | "bad" | "info";
  text: string;
}

export interface AllocatePreset {
  invoiceKey?: string;
  eventKey?: string;
  amount?: string;
}

export interface VerifyProgressLike {
  done: number;
  total: number;
}

export type VerifyState =
  | { phase: "idle" }
  | { phase: "running"; tampered?: TamperKind; progress?: VerifyProgressLike }
  | { phase: "done"; report: VerifyReport };

// The engine's newer calls take options (a progress callback, where an imported file came from).
// They are called through these shapes, so that this compiles against an engine with or without them.
type VerifyOpts = { onProgress?: (progress: VerifyProgressLike) => void };
type ImportSource = { source?: "sample" | "uploaded" };
const verifyWith = (s: Session, opts: VerifyOpts) => (s.verify as (o?: VerifyOpts) => Promise<VerifyReport>).call(s, opts);
const tamperWith = (s: Session, kind: TamperKind, opts: VerifyOpts) => (s.tamper as (k: TamperKind, o?: VerifyOpts) => Promise<VerifyReport>).call(s, kind, opts);
const importWith = (s: Session, xml: string, opts?: ImportSource) => (s.importXml as (x: string, o?: ImportSource) => ReturnType<Session["importXml"]>).call(s, xml, opts);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export { prefersReducedMotion };

/**
 * One fixture ledger and everything a page does with it: open a scenario, look at evidence, try and
 * sign an allocation, run the verifier on it or on a tampered copy, import instructions.
 *
 * `guided` is the judge path: six steps, each of which opens its scenario, and the URL's hash
 * (`#step-3`) follows the step. Without it the page chooses scenarios itself (`openScenario`).
 */
export function useLedger({ guided }: { guided: boolean }) {
  const [stepIndex, setStepIndex] = useState(0);
  const [scenario, setScenario] = useState<ScenarioId>("S1");
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<LedgerView | null>(null);
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  const [allocate, setAllocate] = useState<{ open: boolean; preset: AllocatePreset }>({ open: false, preset: {} });
  const [verify, setVerify] = useState<VerifyState>({ phase: "idle" });
  const [trace, setTrace] = useState<TraceLine[]>([]);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [rejection, setRejection] = useState<Rejection | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState(false);
  const [pulseTamper, setPulseTamper] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const req = useRef(0);
  const flashN = useRef(0);
  const toastN = useRef(0);
  const verifyRef = useRef<HTMLElement | null>(null);

  const refresh = useCallback((s: Session) => {
    setView(s.view());
    setInfo(s.info());
  }, []);

  const toast = useCallback((tone: Toast["tone"], text: string) => {
    const id = ++toastN.current;
    setToasts((t) => [...t.slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200);
  }, []);

  const scrollToVerify = useCallback(() => {
    setTimeout(() => verifyRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" }), 60);
  }, []);

  const runVerify = useCallback(
    async (s: Session) => {
      setVerify({ phase: "running" });
      const [report] = await Promise.all([verifyWith(s, { onProgress: (progress) => setVerify({ phase: "running", progress }) }), sleep(prefersReducedMotion() ? 0 : 350)]);
      setVerify({ phase: "done", report });
    },
    [],
  );

  const openScenario = useCallback(
    async (id: ScenarioId, autoVerify = false) => {
      const my = ++req.current;
      setScenario(id);
      setLoading(true);
      setLoadError(null);
      setDrawer(null);
      setAllocate({ open: false, preset: {} });
      setTrace([]);
      setFlash(null);
      setRejection(null);
      setVerify({ phase: "idle" });
      setToasts([]);
      let s: Session;
      try {
        s = await engine.open(id);
      } catch (e) {
        if (my !== req.current) return;
        setLoading(false);
        setLoadError(e instanceof Error ? e.message : "The ledger could not be opened.");
        return;
      }
      if (my !== req.current) return;
      setSession(s);
      refresh(s);
      setLoading(false);
      if (autoVerify) void runVerify(s);
    },
    [refresh, runVerify],
  );

  const goStep = useCallback(
    async (i: number) => {
      const step = STEPS[i];
      if (!step) return;
      setStepIndex(i);
      try {
        history.replaceState(history.state, "", `#step-${step.n}`);
      } catch {
        /* sandboxed: the URL just won't track the step */
      }
      await openScenario(step.scenario, step.autoVerify);
    },
    [openScenario],
  );

  useEffect(() => {
    if (!guided) {
      void openScenario("S1");
      return;
    }
    const fromHash = () => {
      const n = Number(window.location.hash.match(/^#step-([1-6])$/)?.[1]);
      return n ? n - 1 : null;
    };
    void goStep(fromHash() ?? 0);
    const onHash = () => {
      const i = fromHash();
      if (i !== null) void goStep(i);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [guided, goStep, openScenario]);

  const markChanged = useCallback(() => setVerify({ phase: "idle" }), []);

  const doFlash = useCallback((invoiceKey: string, eventKey: string, kind: Flash["kind"]) => {
    setFlash({ invoiceKey, eventKey, kind, n: ++flashN.current, at: artNow() });
  }, []);

  /** Commit a signed allocation from the dialog. */
  const commitAllocate = useCallback(
    async (signer: Parameters<Session["allocateWith"]>[0], invoiceKey: string, eventKey: string, amount: string): Promise<AllocateResult> => {
      if (!session) return { ok: false, code: "unknown", plain: "No ledger is open." };
      const r = await session.allocateWith(signer, invoiceKey as Hex32, eventKey, amount);
      if (r.ok) {
        refresh(session);
        markChanged();
        setRejection(null);
        if (r.note !== "duplicate_ignored") doFlash(invoiceKey, eventKey, "accept");
        const inv = session.view().invoices.find((i) => i.invoiceKey === invoiceKey);
        toast(r.note === "duplicate_ignored" ? "info" : "ok", r.note === "duplicate_ignored" ? (r.plain ?? "Already recorded. Nothing changed.") : `Signed. ${inv?.endToEndId ?? "The invoice"} is now ${inv?.status === "settled" ? "settled" : "partly paid"}.`);
      } else {
        setRejection({ invoiceKey, eventKey, code: r.code, plain: r.plain });
        doFlash(invoiceKey, eventKey, "reject");
      }
      return r;
    },
    [session, refresh, markChanged, doFlash, toast],
  );

  const playDoubleAssign = useCallback(async () => {
    if (!session || busy) return;
    const v = session.view();
    const [a, b] = v.invoices;
    const ev = v.events[0];
    if (!a || !b || !ev) return;
    setBusy(true);
    setRejection(null);
    setTrace([]);
    const pace = prefersReducedMotion() ? 0 : 750;
    const push = (l: TraceLine) => setTrace((t) => [...t, l]);
    const signer = demoSigner();

    push({ tone: "info", text: `Signing the full ${fmt(ev.value)} of this transfer to ${a.endToEndId}…` });
    await sleep(pace / 2);
    const r1 = await session.allocateWith(signer, a.invoiceKey, ev.eventKey, ev.value);
    if (r1.ok) {
      refresh(session);
      doFlash(a.invoiceKey, ev.eventKey, "accept");
      push({ tone: "ok", text: `${a.endToEndId} accepted. Settled by a signer (SIGNER).` });
    } else {
      push({ tone: "bad", text: r1.plain, code: r1.code });
    }
    await sleep(pace);

    push({ tone: "info", text: `Now the same ${fmt(ev.value)} to ${b.endToEndId}…` });
    await sleep(pace / 2);
    const r2 = await session.tryAllocate(b.invoiceKey, ev.eventKey, ev.value);
    if (!r2.ok) {
      setRejection({ invoiceKey: b.invoiceKey, eventKey: ev.eventKey, code: r2.code, plain: r2.plain });
      doFlash(b.invoiceKey, ev.eventKey, "reject");
      push({ tone: "bad", text: `Rejected: ${r2.plain}`, code: r2.code });
    } else {
      push({ tone: "info", text: "The second assignment was allowed." });
    }
    await sleep(pace);

    push({ tone: "info", text: "Verifier, on a report that contains both…" });
    setVerify({ phase: "running", tampered: "extra-allocation" });
    await sleep(pace / 2);
    const vr = await session.tamper("extra-allocation");
    setVerify({ phase: "done", report: vr });
    const overallocated = (c: (typeof vr.checks)[number]) => c.code === "event_overallocated" || ((c as { codes?: string[] }).codes?.includes("event_overallocated") ?? false);
    const failed = vr.checks.find((c) => c.status === "fail" && overallocated(c)) ?? vr.checks.find((c) => c.status === "fail");
    push({ tone: vr.ok ? "info" : "bad", text: vr.ok ? "Verified." : `Rejected: ${failed?.plain ?? vr.summary}`, ...(failed?.code ? { code: failed.code } : {}) });
    scrollToVerify();
    setBusy(false);
  }, [session, busy, refresh, doFlash, scrollToVerify]);

  const runTamper = useCallback(
    async (kind: TamperKind) => {
      if (!session) return;
      setVerify({ phase: "running", tampered: kind });
      const [report] = await Promise.all([tamperWith(session, kind, { onProgress: (progress) => setVerify({ phase: "running", tampered: kind, progress }) }), sleep(prefersReducedMotion() ? 0 : 450)]);
      setVerify({ phase: "done", report });
    },
    [session],
  );

  const importXml = useCallback(
    async (xml: string, opts?: ImportSource) => {
      if (!session) return { ok: false as const, error: "No ledger is open." };
      const r = await importWith(session, xml, opts);
      if (r.ok) {
        refresh(session);
        markChanged();
      }
      return r;
    },
    [session, refresh, markChanged],
  );

  /** Takes a displaced signed allocation off a fixture ledger, when its session can. */
  const withdraw = useCallback(
    (digest: string) => {
      const can = session as (Session & { withdraw?: (digest: Hex32) => { ok: true } | { ok: false; plain: string } }) | null;
      if (!can?.withdraw) return toast("bad", "This ledger cannot withdraw an allocation.");
      const r = can.withdraw(digest as Hex32);
      if (!r.ok) return toast("bad", r.plain);
      refresh(can);
      markChanged();
      setDrawer(null);
      toast("ok", "Withdrawn. The ledger no longer holds that signature.");
    },
    [session, refresh, markChanged, toast],
  );

  // A fixture ledger's report is checked against the chain file saved with it. The chain file
  // records the anchor of the report as it stands, so the two are a pair only from one state:
  // what was saved last is remembered, to say when the other half has gone stale.
  const hasChainFile = useMemo(() => chainFileOf(session) !== null, [session, view]);
  const savedPair = useRef<Record<PairFile, string | null>>({ "report.json": null, "chain.json": null });
  useEffect(() => {
    savedPair.current = { "report.json": null, "chain.json": null };
  }, [session]);

  const savePairFile = useCallback(
    (name: PairFile) => {
      if (!session) return;
      const now: Record<PairFile, string | null> = { "report.json": `${JSON.stringify(session.report(), null, 2)}\n`, "chain.json": chainFileOf(session) };
      const text = now[name];
      if (text === null) return toast("bad", "This ledger has no chain file: its report is checked against QIE mainnet itself.");
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      savedPair.current[name] = text;
      const twin: PairFile = name === "report.json" ? "chain.json" : "report.json";
      if (now[twin] === null) return toast("info", "Saved report.json. Run the command below against it.");
      const before = savedPair.current[twin];
      toast("info", pairSavedNote(name, { saved: before !== null, stale: before !== null && before !== now[twin] }));
    },
    [session, toast],
  );
  const downloadReport = useCallback(() => savePairFile("report.json"), [savePairFile]);
  const downloadChain = useCallback(() => savePairFile("chain.json"), [savePairFile]);

  return {
    guided, scenario, openScenario, loadError, retry: () => (guided ? goStep(stepIndex) : openScenario(scenario)),
    stepIndex, step: STEPS[stepIndex]!, session, view, info, loading, drawer, setDrawer, allocate, setAllocate,
    verify, runVerify: () => (session ? runVerify(session) : undefined), runTamper, trace, flash, rejection, setRejection, toasts, busy,
    goStep, commitAllocate, playDoubleAssign, importXml, downloadReport, downloadChain, hasChainFile, withdraw, verifyRef, scrollToVerify, pulseTamper, setPulseTamper, toast,
  };
}

export type Ledger = ReturnType<typeof useLedger>;

import { formatQusdc } from "../lib/format";
const fmt = (v: string) => formatQusdc(v);
