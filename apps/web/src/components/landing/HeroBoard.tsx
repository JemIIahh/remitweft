import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { HERO_NARROW, HERO_WIDE, heroModel } from "../../art/scenes";
import { useScrollCue } from "../../lib/useScrollCue";
import { CodePill, EvidenceChip, Icon, StatusChip } from "../ui";
import { WeaveCanvas, artNow, prefersReducedMotion, type WeaveBuilder } from "../WeaveCanvas";
import { HERO_STAGES, STAGE_LABEL, STAGE_MS, heroCrossings, nextStage, stageCopy, stageStatuses, type HeroChoice, type HeroCrossing } from "./heroStory";

const INVOICES = ["INV-A", "INV-B"] as const;
const TX = "0xf0b098c4…a864";
/** The band's width from which the cloth is drawn at its wider proportions. */
const WIDE_FROM = 900;

function Caption({ kind }: { kind: HeroCrossing }) {
  if (kind === "hint")
    return (
      <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-hint uppercase">
        <Icon name="question" size={12} />
        Hint<span className="max-sm:hidden">, not evidence</span>
      </span>
    );
  if (kind === "signer")
    return (
      <span className="flex items-center gap-2 whitespace-nowrap">
        <EvidenceChip kind="SIGNER" quiet />
        <span className="num font-mono text-[11px] text-bone">50.00</span>
      </span>
    );
  if (kind === "reject")
    return (
      <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-bad uppercase">
        <Icon name="cross" size={12} />
        Refused
      </span>
    );
  return null;
}

const CHIP =
  "relative inline-flex min-h-9 shrink-0 items-center gap-2 overflow-hidden rounded-full px-3.5 font-mono text-[10.5px] tracking-[0.12em] whitespace-nowrap text-muted uppercase transition-colors hover:text-bone motion-reduce:transition-none aria-pressed:bg-raised aria-pressed:text-bone";

/**
 * The landing's hero piece, and its one focal object: a small ledger woven in cloth. Two invoices
 * hang as warp threads, one transfer is shot across as weft, and each crossing asks whether that
 * transfer paid that invoice. Under it, one quiet line says what the cloth is showing, and a dock
 * of five stage chips plays it through (Instructed, Paid, Unresolved, Signed, Verified). Any chip
 * can be pressed, and at "Signed" the viewer picks who the signer signs for: signing for both is
 * refused, as the rules refuse it.
 *
 * It plays only while it is on screen and motion is welcome. With reduced motion it does not play
 * on its own, and opens on "Unresolved", the state the product exists for.
 */
export function HeroBoard() {
  const band = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < WIDE_FROM);
  const [index, setIndex] = useState(() => (prefersReducedMotion() ? 2 : 0));
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [choice, setChoice] = useState<HeroChoice>("A");
  const [onScreen, setOnScreen] = useState(true);
  const stamps = useRef({ since: artNow(), choiceAt: 0 });
  const dock = useScrollCue<HTMLDivElement>();
  const stage = HERO_STAGES[index] ?? "instructed";
  const layout = narrow ? HERO_NARROW : HERO_WIDE;

  useEffect(() => {
    const el = band.current;
    if (!el) return;
    const measure = () => setNarrow(el.getBoundingClientRect().width < WIDE_FROM);
    measure();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resized?.observe(el);
    const seen = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true));
    seen?.observe(el);
    return () => {
      resized?.disconnect();
      seen?.disconnect();
    };
  }, []);

  const go = useCallback((to: number, byHand: boolean) => {
    stamps.current.since = artNow();
    setIndex(to);
    if (byHand) setPlaying(false);
    // Played on its own, the story signs for INV-A; a refusal is something the viewer asks for.
    else setChoice("A");
  }, []);

  useEffect(() => {
    if (!playing || !onScreen) return;
    const timer = setTimeout(() => go(nextStage(index), false), STAGE_MS[stage]);
    return () => clearTimeout(timer);
  }, [playing, onScreen, index, stage, go]);

  const choose = (next: HeroChoice) => {
    stamps.current.choiceAt = artNow();
    setChoice(next);
    setPlaying(false);
  };

  const build = useCallback<WeaveBuilder>(
    ({ w, h, cell }, t) => heroModel(w, h, cell, t, { stage, choice, layout, since: stamps.current.since, choiceAt: stamps.current.choiceAt }),
    [stage, choice, layout],
  );

  const copy = stageCopy(stage, choice);
  const crossings = heroCrossings(stage, choice);
  const statuses = stageStatuses(stage, choice);
  const hasTransfer = stage !== "instructed";

  return (
    <div data-testid="hero-board" data-stage={stage} data-choice={choice}>
      <p className="sr-only">
        A small ledger woven in cloth: two invoices hang as warp threads, INV-A and INV-B, 50.00 QUSDC each, and one 50.00 transfer runs across them as weft. The stages below play it through.
      </p>
      <div ref={band} className="relative isolate h-[19rem] overflow-hidden border-y border-line sm:h-[21.5rem] lg:h-[22rem]">
        <WeaveCanvas build={build} cell={3} className="absolute inset-0 size-full" testId="hero-art" />
        <div aria-hidden="true" className="scanlines pointer-events-none absolute inset-0" />

        {/* The invoices' tags: each hangs where its warp begins. */}
        {INVOICES.map((name, i) => (
          <div
            key={name}
            aria-hidden="true"
            className="absolute grid w-[7.75rem] -translate-x-1/2 grid-cols-1 gap-2 rounded-xl border border-line bg-panel px-2.5 py-2 sm:w-[11.5rem] sm:px-3 sm:py-2.5"
            style={{ left: `${(layout.warpX[i] ?? 0) * 100}%`, bottom: `${(1 - layout.warpTop) * 100}%` }}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[15px] leading-none font-semibold tracking-[-0.02em] whitespace-nowrap text-bone sm:text-[17px]">{name}</span>
              <span className="num font-mono text-[11px] whitespace-nowrap text-bone">50.00</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <StatusChip status={statuses[i] ?? "outstanding"} evidence="SIGNER" compact />
              <span className="font-mono text-[9.5px] tracking-[0.1em] text-imported uppercase max-sm:hidden">Imported</span>
            </div>
          </div>
        ))}

        {/* The transfer's label rides on the weft, where it starts. */}
        <div
          aria-hidden="true"
          data-shown={hasTransfer}
          className="absolute flex -translate-y-full items-center gap-2.5 rounded-md border border-line bg-ink/90 px-2 py-1.5 opacity-0 transition-opacity duration-500 data-[shown=true]:opacity-100 motion-reduce:transition-none"
          style={{ left: `${layout.weftFrom * 100}%`, top: `calc(${layout.weftY * 100}% - ${Math.round(layout.pitch * 0.4) + 8}px)` }}
        >
          <EvidenceChip kind="CHAIN" quiet />
          <span className="font-mono text-[11px] whitespace-nowrap text-bone">
            <span className="num">50.00</span>
            <span className="text-muted max-lg:hidden"> · {TX}</span>
          </span>
        </div>

        {/* What each crossing is, in words: the colour never says it alone. */}
        {crossings.map((kind, i) => (
          <div
            key={INVOICES[i]}
            aria-hidden="true"
            className="absolute -translate-x-1/2"
            style={{ left: `${(layout.warpX[i] ?? 0) * 100}%`, top: `calc(${layout.weftY * 100}% + ${Math.round(layout.pitch * 0.76) + 6}px)` }}
          >
            <span key={kind} className="rise block rounded-md bg-ink/85 px-1.5 py-1 empty:hidden">
              <Caption kind={kind} />
            </span>
          </div>
        ))}
      </div>

      {/* One line for what the cloth is showing, and the dock that plays it. */}
      <div className="grid grid-cols-1 items-center gap-x-10 gap-y-4 px-4 py-4 sm:px-8 lg:grid-cols-[auto_minmax(0,1fr)_auto]">
        <div aria-live="polite" className="grid min-w-0 grid-cols-1 gap-1 lg:order-2" data-testid="hero-caption">
          <p key={`${stage}-${choice}`} className="rise flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[17px] leading-snug font-medium tracking-[-0.01em] text-bone">
            {copy.head}
            {copy.code ? <CodePill>{copy.code}</CodePill> : null}
            {stage === "verified" ? <span className="font-mono text-[10.5px] tracking-[0.14em] text-chain uppercase">Valid</span> : null}
          </p>
          <p className="max-w-3xl text-[13.5px] leading-relaxed text-muted">{copy.body}</p>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-2.5 lg:order-1">
          <div ref={dock} className="scroll-cue no-scrollbar -mx-4 min-w-0 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <div role="toolbar" aria-label="Stages" className="inline-flex items-center gap-1 rounded-full border border-line p-1">
              <button
                type="button"
                onClick={() => {
                  if (!playing) stamps.current.since = artNow();
                  setPlaying(!playing);
                }}
                aria-label={playing ? "Pause" : "Play"}
                className="grid size-9 shrink-0 grid-cols-1 place-items-center rounded-full text-muted transition-colors hover:bg-raised hover:text-bone motion-reduce:transition-none"
              >
                <Icon name={playing ? "pause" : "play"} size={13} />
              </button>
              {HERO_STAGES.map((s, i) => (
                <button key={s} type="button" aria-pressed={i === index} onClick={() => go(i, true)} className={CHIP} data-testid={`stage-${s}`}>
                  <span aria-hidden="true" className="opacity-55">
                    {i + 1}
                  </span>
                  {STAGE_LABEL[s]}
                  {i === index && playing ? (
                    <span key={`${index}-${stamps.current.since}`} aria-hidden="true" className="stage-fill absolute inset-x-0 bottom-0 h-[2px] bg-chain/70" style={{ "--stage-ms": `${STAGE_MS[s]}ms` } as CSSProperties} />
                  ) : null}
                </button>
              ))}
            </div>
          </div>
          <p className="flex items-center gap-2 font-mono text-[10px] tracking-[0.12em] whitespace-nowrap text-muted uppercase" title="An illustration with the demo ledger's numbers. Nothing here was read from QIE mainnet.">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
            <span className="text-hint">Local fixture</span>
            <span>· the demo ledger's numbers</span>
          </p>
        </div>

        {/* The what-if: who does the signer sign for? It has its place whether or not it is shown, so the row does not jump. */}
        <div data-shown={stage === "signed"} className="grid grid-cols-1 gap-2 data-[shown=false]:hidden lg:order-3 lg:w-[15.5rem] lg:data-[shown=false]:invisible lg:data-[shown=false]:grid">
          <span className="font-mono text-[10px] tracking-[0.14em] text-muted uppercase">What if the signer signs for</span>
          <div role="group" aria-label="Who the signer signs for" className="inline-flex w-fit items-center gap-1 rounded-full border border-line p-1">
            {(["A", "B", "both"] as const).map((c) => (
              <button
                key={c}
                type="button"
                tabIndex={stage === "signed" ? 0 : -1}
                aria-pressed={choice === c}
                onClick={() => choose(c)}
                data-testid={`sign-${c}`}
                className="min-h-8 rounded-full px-3 font-mono text-[10.5px] tracking-[0.1em] text-muted uppercase transition-colors hover:text-bone aria-pressed:bg-bone aria-pressed:text-ink motion-reduce:transition-none"
              >
                {c === "both" ? "Both" : `INV-${c}`}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
