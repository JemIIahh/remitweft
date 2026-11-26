import { useCallback, useEffect, useRef, useState } from "react";
import { engine } from "../engine";
import type { Hex32 } from "@remitweft/core";
import type { AllocateResult, LedgerView, Session, SessionInfo, TamperKind, VerifyProgress, VerifyReport } from "../engine";
import { demoSigner } from "../wallet/signer";
import { STEPS } from "../judge/steps";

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

export type VerifyState =
  | { phase: "idle" }
  | { phase: "running"; tampered?: TamperKind; progress?: VerifyProgress }
  | { phase: "done"; report: VerifyReport };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useWeave() {
  const [stepIndex, setStepIndex] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<LedgerView | null>(null);
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  const [allocate, setAllocate] = useState<{ open: boolean; preset: AllocatePreset }>({ open: false, preset: {} });
  const [importOpen, setImportOpen] = useState(false);
  const [verify, setVerify] = useState<VerifyState>({ phase: "idle" });
  const [trace, setTrace] = useState<TraceLine[]>([]);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [rejection, setRejection] = useState<Rejection | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState(false);
  const [pulseTamper, setPulseTamper] = useState(0);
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
      const [report] = await Promise.all([s.verify({ onProgress: (progress) => setVerify({ phase: "running", progress }) }), sleep(prefersReducedMotion() ? 0 : 350)]);
      setVerify({ phase: "done", report });
    },
    [],
  );

  const goStep = useCallback(
    async (i: number) => {
      const step = STEPS[i];
      if (!step) return;
      const my = ++req.current;
      setStepIndex(i);
      try {
        history.replaceState(null, "", `#step-${step.n}`);
      } catch {
        /* file:// or sandboxed: the URL just won't track the step */
      }
      setLoading(true);
      setDrawer(null);
      setAllocate({ open: false, preset: {} });
      setTrace([]);
      setFlash(null);
      setRejection(null);
      setVerify({ phase: "idle" });
      setToasts([]);
      const s = await engine.open(step.scenario);
      if (my !== req.current) return;
      setSession(s);
      refresh(s);
      setLoading(false);
      if (step.autoVerify) void runVerify(s);
    },
    [refresh, runVerify],
  );

  useEffect(() => {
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
  }, [goStep]);

  const markChanged = useCallback(() => setVerify({ phase: "idle" }), []);

  const doFlash = useCallback((invoiceKey: string, eventKey: string, kind: Flash["kind"]) => {
    setFlash({ invoiceKey, eventKey, kind, n: ++flashN.current });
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
    const failed = vr.checks.find((c) => c.status === "fail" && c.codes?.includes("event_overallocated")) ?? vr.checks.find((c) => c.status === "fail");
    push({ tone: vr.ok ? "info" : "bad", text: vr.ok ? "Verified." : `Rejected: ${failed?.plain ?? vr.summary}`, ...(failed?.code ? { code: failed.code } : {}) });
    scrollToVerify();
    setBusy(false);
  }, [session, busy, refresh, doFlash, scrollToVerify]);

  const runTamper = useCallback(
    async (kind: TamperKind) => {
      if (!session) return;
      setVerify({ phase: "running", tampered: kind });
      const [report] = await Promise.all([session.tamper(kind, { onProgress: (progress) => setVerify({ phase: "running", tampered: kind, progress }) }), sleep(prefersReducedMotion() ? 0 : 450)]);
      setVerify({ phase: "done", report });
    },
    [session],
  );

  const importXml = useCallback(
    async (xml: string, opts?: { source?: "sample" | "uploaded" }) => {
      if (!session) return { ok: false as const, error: "No ledger is open." };
      const r = await session.importXml(xml, opts);
      if (r.ok) {
        refresh(session);
        markChanged();
      }
      return r;
    },
    [session, refresh, markChanged],
  );

  const downloadReport = useCallback(() => {
    if (!session) return;
    const blob = new Blob([JSON.stringify(session.report(), null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "report.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("info", "Saved report.json. Run the command below against it.");
  }, [session, toast]);

  return {
    stepIndex, step: STEPS[stepIndex]!, session, view, info, loading, drawer, setDrawer, allocate, setAllocate, importOpen, setImportOpen,
    verify, runVerify: () => (session ? runVerify(session) : undefined), runTamper, trace, flash, rejection, setRejection, toasts, busy,
    goStep, commitAllocate, playDoubleAssign, importXml, downloadReport, verifyRef, scrollToVerify, pulseTamper, setPulseTamper, toast,
  };
}

export type Weave = ReturnType<typeof useWeave>;

import { formatQusdc } from "../lib/format";
const fmt = (v: string) => formatQusdc(v);
