import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { HERO_NARROW, HERO_WIDE, heroModel } from "../../art/scenes";
import { useScrollCue } from "../../lib/useScrollCue";
import { CodePill, DotChip, EvidenceChip, Icon, Micro, SEGMENT, SEGMENTS, StatusChip } from "../ui";
import { WeaveCanvas, artNow, prefersReducedMotion, type WeaveBuilder } from "../WeaveCanvas";
import { HERO_STAGES, STAGE_LABEL, STAGE_MS, heroCrossings, nextStage, stageCopy, stageStatuses, type HeroChoice, type HeroCrossing } from "./heroStory";

const INVOICES = ["INV-A", "INV-B"] as const;
const TX = "0xf0b098c4…a864";
/** The band's width from which the card sits on the cloth, at its left, and the invoices move right to make room. */
const WIDE_FROM = 1180;

function Caption({ kind }: { kind: HeroCrossing }) {
  if (kind === "hint")
    return (
      <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-hint uppercase">
        <Icon name="question" size={12} />
        Hint, not evidence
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
        Rejected
      </span>
    );
  return null;
}

/**
 * The landing's hero piece: a small ledger woven in cloth. Two invoices hang as warp threads, one
 * transfer is shot across as weft, and each crossing asks whether that transfer paid that invoice.
 * A dock of five stage chips plays it through (Instructed, Paid, Unresolved, Signed, Verified);
 * any chip can be pressed, and at "Signed" the viewer picks who the signer signs for. Signing for
 * both is refused, as the rules refuse it.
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

  const card = (
    <div className="on-paper grid grid-cols-1 content-start gap-3 rounded-2xl bg-paper p-5 text-ink sm:p-6" aria-live="polite">
      <Micro marker>
        Stage {index + 1} of {HERO_STAGES.length} · {STAGE_LABEL[stage]}
      </Micro>
      <p key={`${stage}-${choice}`} className="rise text-[1.55rem] leading-[1.08] font-semibold tracking-[-0.035em] text-balance">
        {copy.head}
      </p>
      <p className="text-[14px] leading-relaxed text-ink/70">
        {copy.body} {copy.code ? <CodePill>{copy.code}</CodePill> : null}
      </p>
      {stage === "signed" ? (
        <div className="mt-1 grid grid-cols-1 gap-2">
          <p className="font-mono text-[10px] tracking-[0.14em] text-ink/60 uppercase">What if the signer signs for</p>
          <div role="group" aria-label="Who the signer signs for" className="inline-flex w-fit items-center gap-1 rounded-full border border-ink/20 p-1">
            {(["A", "B", "both"] as const).map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={choice === c}
                onClick={() => choose(c)}
                className="min-h-8 rounded-full px-3 font-mono text-[10.5px] tracking-[0.1em] text-ink/70 uppercase transition-colors hover:text-ink aria-pressed:bg-ink aria-pressed:text-bone motion-reduce:transition-none"
              >
                {c === "both" ? "Both" : `INV-${c}`}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {stage === "verified" ? (
        <DotChip dot="bg-chain" className="mt-1 w-fit text-chain">
          Valid
        </DotChip>
      ) : null}
    </div>
  );

  return (
    <div data-testid="hero-board" data-stage={stage} data-choice={choice}>
      <p className="sr-only">
        A small ledger woven in cloth: two invoices hang as warp threads, INV-A and INV-B, 50.00 QUSDC each, and one 50.00 transfer runs across them as weft. The stages below play it through.
      </p>
      <div ref={band} className="relative isolate h-[21.5rem] overflow-hidden border-y border-line md:h-[23.5rem]">
        <WeaveCanvas build={build} cell={3} className="absolute inset-0 size-full" testId="hero-art" />
        <div aria-hidden="true" className="scanlines pointer-events-none absolute inset-0" />
        {narrow ? null : <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-[36%] bg-linear-to-r from-ink via-ink/85 to-transparent" />}

        {/* The invoices' tags: each hangs where its warp begins. */}
        {INVOICES.map((name, i) => (
          <div
            key={name}
            aria-hidden="true"
            className="absolute grid grid-cols-1 w-[8.5rem] -translate-x-1/2 gap-2.5 rounded-xl border border-line bg-panel p-2.5 md:w-[13.5rem] md:p-3"
            style={{ left: `${(layout.warpX[i] ?? 0) * 100}%`, bottom: `${(1 - layout.warpTop) * 100}%` }}
          >
            <div className="flex items-center justify-between gap-2">
              <EvidenceChip kind="IMPORTED" quiet />
              <span className="font-mono text-[11px] whitespace-nowrap text-bone">
                <span className="num">50.00</span>
                <span className="text-muted max-md:hidden"> QUSDC</span>
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
              <span className="text-[16px] leading-none font-semibold tracking-[-0.02em] whitespace-nowrap text-bone md:text-[17px]">{name}</span>
              <StatusChip status={statuses[i] ?? "outstanding"} evidence="SIGNER" />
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
            <span className="text-muted max-md:hidden"> · {TX}</span>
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

        {narrow ? null : <div className="absolute bottom-7 left-8 w-[21.5rem]">{card}</div>}
      </div>

      {narrow ? <div className="px-4 pt-4 sm:px-8">{card}</div> : null}

      {/* The dock: play or pause, and the five stages. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-4 sm:px-8">
        <div ref={dock} className="scroll-cue no-scrollbar -mx-4 min-w-0 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div role="toolbar" aria-label="Stages" className={`${SEGMENTS} max-w-none`}>
            <button
              type="button"
              onClick={() => {
                if (!playing) stamps.current.since = artNow();
                setPlaying(!playing);
              }}
              aria-label={playing ? "Pause" : "Play"}
              className="grid grid-cols-1 size-9 shrink-0 place-items-center rounded-full bg-raised text-bone transition-colors hover:bg-line motion-reduce:transition-none"
            >
              <Icon name={playing ? "pause" : "play"} size={14} />
            </button>
            {HERO_STAGES.map((s, i) => (
              <button key={s} type="button" aria-pressed={i === index} onClick={() => go(i, true)} className={`${SEGMENT} relative overflow-hidden`} data-testid={`stage-${s}`}>
                <span aria-hidden="true" className="opacity-55">
                  {i + 1}
                </span>
                {STAGE_LABEL[s]}
                {i === index && playing ? (
                  <span key={`${index}-${stamps.current.since}`} aria-hidden="true" className="stage-fill absolute inset-x-0 bottom-0 h-[2px] bg-ink/45" style={{ "--stage-ms": `${STAGE_MS[s]}ms` } as CSSProperties} />
                ) : null}
              </button>
            ))}
          </div>
        </div>
        <p className="flex items-center gap-2.5 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
          <span>
            <span className="text-hint">Local fixture</span> · an illustration with the demo ledger's numbers
          </span>
        </p>
      </div>
    </div>
  );
}
