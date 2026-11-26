import { useCallback, useEffect, useRef, useState } from "react";
import { Knot, type KnotState } from "../board/Knot";
import { CARD_HEAVY, CodePill, EvidenceChip, GLASS_PILL, INNER, Icon, MICRO, SEGMENT, SEGMENTS, StatusChip, Stepper } from "../ui";
import { prefersReducedMotion } from "../../lib/motion";
import { HERO_STAGES, STAGE_LABEL, STAGE_MS, heroCrossings, nextStage, stageCopy, stageStatuses, type HeroChoice, type HeroCrossing } from "./heroStory";

const INVOICES = ["INV-A", "INV-B"] as const;
const TX = "0xf0b098c4…a864";
const STEPS = HERO_STAGES.map((s) => ({ key: s, label: STAGE_LABEL[s] }));

const KNOT: Record<Exclude<HeroCrossing, "none">, KnotState> = { plain: "plain", hint: "hint", signer: "lit", reject: "reject" };

function Caption({ kind }: { kind: HeroCrossing }) {
  if (kind === "hint")
    return (
      <span className="text-xs font-medium whitespace-nowrap text-hint">
        Hint<span className="max-sm:hidden">, not evidence</span>
      </span>
    );
  if (kind === "signer")
    return (
      <span className="flex items-center gap-2 whitespace-nowrap">
        <EvidenceChip kind="SIGNER" quiet />
        <span className="num text-xs font-bold text-bone">50.00</span>
      </span>
    );
  if (kind === "reject") return <span className="text-xs font-bold whitespace-nowrap text-bad">Refused</span>;
  return null;
}

/**
 * The landing's hero piece, and its one focal object: a small ledger, drawn as threads. Two
 * invoices hang as thin lines, one transfer runs across them, and each crossing asks whether that
 * transfer paid that invoice. Over it, five steps on a line play it through (Instructed, Paid,
 * Unresolved, Signed, Verified); under it, one line says what the threads are showing. Any step
 * can be pressed, and at "Signed" the viewer picks who the signer signs for: signing for both is
 * refused, as the rules refuse it.
 *
 * It plays only while it is on screen and motion is welcome. With reduced motion it does not play
 * on its own, and opens on "Unresolved", the state the product exists for.
 */
export function HeroBoard() {
  const card = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(() => (prefersReducedMotion() ? 2 : 0));
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [choice, setChoice] = useState<HeroChoice>("A");
  const [onScreen, setOnScreen] = useState(true);
  /** counts the times a stage began, so that the line's fill starts again with it */
  const [turn, setTurn] = useState(0);
  const stage = HERO_STAGES[index] ?? "instructed";

  useEffect(() => {
    const el = card.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const go = useCallback((to: number, byHand: boolean) => {
    setTurn((n) => n + 1);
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

  /** Who the signer signs for. Asked at any stage, it goes to "Signed" to show the answer. */
  const choose = (next: HeroChoice) => {
    setChoice(next);
    setPlaying(false);
    const signed = HERO_STAGES.indexOf("signed");
    if (index !== signed) {
      setTurn((n) => n + 1);
      setIndex(signed);
    }
  };

  const copy = stageCopy(stage, choice);
  const crossings = heroCrossings(stage, choice);
  const statuses = stageStatuses(stage, choice);
  const hasTransfer = stage !== "instructed";

  return (
    <div ref={card} data-testid="hero-board" data-stage={stage} data-choice={choice} className={`${CARD_HEAVY} grid grid-cols-1 gap-6 p-6 sm:gap-8 sm:p-8`}>
      <p className="sr-only">
        A small ledger, drawn as threads: two invoices hang as lines, INV-A and INV-B, 50.00 QUSDC each, and one 50.00 transfer runs across them. The steps play it through.
      </p>

      <div className="flex items-center justify-between gap-4">
        <span className={`${GLASS_PILL} text-hint`} title="An illustration with the demo ledger's numbers. Nothing here was read from QIE mainnet.">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
          Local fixture
        </span>
        <button
          type="button"
          onClick={() => {
            if (!playing) setTurn((n) => n + 1);
            setPlaying(!playing);
          }}
          aria-label={playing ? "Pause" : "Play"}
          className="grid size-10 shrink-0 place-items-center rounded-full border border-white/15 bg-black/40 text-muted transition-colors duration-300 hover:border-white/30 hover:text-bone motion-reduce:transition-none"
        >
          <Icon name={playing ? "pause" : "play"} size={14} />
        </button>
      </div>

      <Stepper steps={STEPS} current={index} onGo={(i) => go(i, true)} label="Stages" stepTestId={(s) => `stage-${s.key}`} numbered={false} namesFrom="sm" fillMs={playing && onScreen ? STAGE_MS[stage] : null} fillKey={`${index}-${turn}`} />

      {/* The threads: invoices down, the transfer across, a knot where they cross. */}
      <div aria-hidden="true" className={`${INNER} grid grid-cols-[5.5rem_repeat(2,minmax(0,1fr))] grid-rows-[auto_8rem] px-4 pt-6 pb-4 sm:grid-cols-[9.5rem_repeat(2,minmax(0,1fr))] sm:px-6`}>
        <span />
        {INVOICES.map((name, i) => (
          <div key={name} className="flex flex-col items-center gap-2 pb-4 text-center">
            <span className="text-base leading-none font-bold tracking-tight text-bone sm:text-lg">{name}</span>
            <span className="num text-sm leading-none text-bone">
              50.00<span className="ml-1 text-[11px] text-soft">QUSDC</span>
            </span>
            <StatusChip status={statuses[i] ?? "outstanding"} evidence="SIGNER" compact />
          </div>
        ))}

        <div data-shown={hasTransfer} className="col-start-1 row-start-2 grid grid-cols-1 content-center justify-items-start gap-2 opacity-0 transition-opacity duration-500 data-[shown=true]:opacity-100 motion-reduce:transition-none">
          <EvidenceChip kind="CHAIN" quiet />
          <span className="num text-sm leading-none text-bone">
            50.00<span className="ml-1 text-[11px] text-soft">QUSDC</span>
          </span>
          <code translate="no" className="rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[11px] text-bone max-sm:hidden">
            {TX}
          </code>
        </div>

        {INVOICES.map((name, i) => (
          <i key={name} className="row-start-2 w-px justify-self-center bg-linear-to-b from-white/45 from-70% to-transparent" style={{ gridColumnStart: i + 2 }} />
        ))}
        <i
          data-shown={hasTransfer}
          className="col-start-2 col-end-4 row-start-2 h-px origin-left scale-x-0 self-center bg-linear-to-r from-white from-85% to-transparent shadow-[0_0_12px_rgb(255_255_255/0.5)] transition-transform duration-700 ease-out data-[shown=true]:scale-x-100 motion-reduce:transition-none"
        />

        {crossings.map((kind, i) => (
          <div key={INVOICES[i]} className="relative z-10 row-start-2 grid place-items-center place-self-center" style={{ gridColumnStart: i + 2 }}>
            {kind === "none" ? null : <Knot key={kind} state={KNOT[kind]} ink="signer" className={kind === "reject" ? "shake" : "pop"} />}
            <span key={`say-${kind}`} className="rise absolute top-[calc(100%+0.5rem)] rounded-md bg-black/80 px-2 py-1 empty:hidden">
              <Caption kind={kind} />
            </span>
          </div>
        ))}
      </div>

      {/* One line for what the threads are showing. Its place is kept, so the card does not jump as it plays. */}
      <div aria-live="polite" className="grid min-h-24 grid-cols-1 content-start gap-2 sm:min-h-20" data-testid="hero-caption">
        <p key={`${stage}-${choice}`} className="rise flex flex-wrap items-baseline gap-x-3 gap-y-1 text-lg leading-snug font-bold tracking-tight text-bone">
          {copy.head}
          {copy.code ? <CodePill>{copy.code}</CodePill> : null}
          {/* the hero's ledger is a local fixture, so its pass is a simulated one and says so */}
          {stage === "verified" ? <span className="text-xs font-bold text-hint">Valid, simulated</span> : null}
        </p>
        <p className="text-sm leading-relaxed text-muted">{copy.body}</p>
      </div>

      {/* The what-if: who does the signer sign for? It can be asked at any stage: the answer is shown at "Signed". */}
      <div className="grid grid-cols-1 gap-3 border-t border-rule pt-6">
        <span className={MICRO}>What if the signer signs for</span>
        <div role="group" aria-label="Who the signer signs for" className={`${SEGMENTS} w-full`}>
          {(["A", "B", "both"] as const).map((c) => (
            <button key={c} type="button" aria-pressed={choice === c} onClick={() => choose(c)} data-testid={`sign-${c}`} className={`${SEGMENT} flex-1`}>
              {c === "both" ? "Both" : `INV-${c}`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
