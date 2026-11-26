import { Link } from "react-router-dom";
import { CalldataStrip } from "../components/CalldataStrip";
import { FactBlocks } from "../components/FactBlocks";
import { HeroBoard } from "../components/landing/HeroBoard";
import { Ticker } from "../components/landing/Ticker";
import { Wordmark } from "../components/Mark";
import { StillWeave } from "../components/StillWeave";
import { H2, Icon, Micro, PILL_SM, PRIMARY, SECONDARY } from "../components/ui";
import { VerifyTerminal } from "../components/VerifyTerminal";
import { LIMITS, NO_GATEWAY, RULE } from "../lib/copy";

// The landing: what RemitWeft is, shown before it is told. A headline, one sentence, two ways in,
// and a small ledger woven in cloth that plays through its five stages. Under it: the three kinds
// of fact, how a reference rides in a payment, a real verifier run, and what it cannot prove.

const BAR_LINKS = [
  ["/app/demo", "Demo"],
  ["/app/verify", "Verify"],
  ["/app/how-it-works", "How it works"],
  ["/app/evidence", "Evidence"],
] as const;

function TopBar() {
  return (
    <header className="flex h-16 items-center gap-4 px-4 sm:gap-8 sm:px-8">
      <Link to="/" className="flex min-h-10 items-center rounded-lg" aria-label="RemitWeft, home">
        <Wordmark />
      </Link>
      <nav aria-label="Main" className="hidden md:block">
        <ul className="flex gap-6 text-sm text-muted">
          {BAR_LINKS.map(([href, label]) => (
            <li key={href}>
              <Link to={href} className="py-2 transition-colors hover:text-bone motion-reduce:transition-none">
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="ml-auto">
        <Link to="/app/demo" aria-label="Launch app" className={`${PILL_SM} bg-bone text-ink hover:bg-white`}>
          Launch<span className="max-sm:hidden">&nbsp;app</span>
        </Link>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative isolate flex min-h-svh flex-col">
      {/* The cloth carries on, faintly, behind the words: the whole hero is on the loom. */}
      <StillWeave name="veil" className="pointer-events-none absolute top-0 right-0 -z-10 h-[26rem] w-[72%] [mask-image:linear-gradient(to_bottom,transparent_22%,black_96%)] max-lg:hidden" />
      <TopBar />
      <div className="grid grid-cols-1 gap-x-12 gap-y-7 px-4 pt-8 pb-9 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-end lg:pt-7 lg:pb-9">
        <div>
          <Micro marker>Payment reconciliation for QUSDC on QIE</Micro>
          <h1 id="hero-title" className="mt-5 text-[2.65rem] leading-[0.98] font-semibold tracking-[-0.045em] text-bone sm:text-6xl lg:text-[clamp(3.4rem,5.5vw,5.2rem)]">
            <span className="md:block">One payment. </span>
            <span className="md:block">Two&nbsp;invoices. </span>
            <span className="text-muted md:block">Paid needs&nbsp;proof.</span>
          </h1>
        </div>
        <div className="grid grid-cols-1 gap-6 lg:pb-2">
          <p className="max-w-md text-base leading-relaxed text-pretty text-muted">
            RemitWeft compares what a treasury instructed with what settled on chain, and marks an invoice paid only when a reference in the payment or a treasury signature says so.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link to="/app/demo" className={PRIMARY}>
              Open the demo
            </Link>
            <Link to="/app/verify" className={SECONDARY}>
              Verify a report
            </Link>
          </div>
        </div>
      </div>
      <HeroBoard />
      <div className="mt-auto">
        <Ticker />
      </div>
    </section>
  );
}

function Facts() {
  return (
    <section aria-labelledby="facts-title" className="px-4 py-20 sm:px-8 md:py-28">
      <h2 id="facts-title" className={`${H2} max-w-4xl`}>
        Three kinds of fact. <span className="text-muted">Never blended.</span>
      </h2>
      <FactBlocks className="mt-10 md:mt-14" />
    </section>
  );
}

function Reference() {
  return (
    <section aria-labelledby="ref-title" className="px-4 pb-20 sm:px-8 md:pb-28">
      <div className="grid grid-cols-1 gap-8 rounded-2xl border border-line bg-panel/40 p-5 sm:p-8 lg:p-10">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-end lg:gap-12">
          <h2 id="ref-title" className={H2}>
            The reference rides <span className="text-muted md:block">in the payment itself.</span>
          </h2>
          <p className="text-[15px] leading-relaxed text-muted">
            QUSDC's transfer ignores bytes after its two arguments. The treasury appends a tag and the instruction's own id, and the payment names its invoice with no signature at all.
          </p>
        </div>
        <CalldataStrip />
      </div>
    </section>
  );
}

function CheckIt() {
  return (
    <section aria-labelledby="check-title" className="px-4 pb-20 sm:px-8 md:pb-28">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
        <div className="grid grid-cols-1 content-start gap-5">
          <h2 id="check-title" className={H2}>
            Check it yourself. <span className="text-muted md:block">Then break it.</span>
          </h2>
          <p className="max-w-md text-[15px] leading-relaxed text-muted">
            The verifier re-reads every transfer from the chain, recomputes the references, recovers each signature and compares the report with the hash its owner anchored. Edit one number and it names the check that caught it.
          </p>
          <Link to="/app/verify" className={`${SECONDARY} mt-1 w-fit`}>
            Verify a report
            <Icon name="arrow" size={13} />
          </Link>
        </div>
        <VerifyTerminal />
      </div>
    </section>
  );
}

function Honesty() {
  return (
    <section aria-labelledby="honest-title" className="px-4 pb-20 sm:px-8 md:pb-28">
      <h2 id="honest-title" className={`${H2} max-w-4xl`}>
        What it proves. <span className="text-muted">And what it cannot.</span>
      </h2>
      <div className="mt-10 grid grid-cols-1 gap-4 md:mt-14 md:grid-cols-2">
        <div className="flex min-h-72 flex-col rounded-2xl border border-line bg-panel p-6 md:p-8">
          <Micro marker>A verification proves</Micro>
          <ul className="mt-6 mb-8 grid grid-cols-1 gap-3.5">
            {LIMITS.proves.map((line) => (
              <li key={line} className="flex gap-3 text-[16px] leading-snug text-bone">
                <Icon name="check" size={16} className="mt-[3px] text-chain" />
                <span className="first-letter:uppercase">{line}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto border-t border-line pt-5 text-[13.5px] leading-relaxed text-muted">Each is a check the verifier runs, and names when it fails.</p>
        </div>
        <div className="on-paper flex min-h-72 flex-col rounded-2xl bg-paper p-6 text-ink md:p-8">
          <Micro marker>It cannot prove</Micro>
          <ul className="mt-6 mb-8 grid grid-cols-1 gap-3.5">
            {LIMITS.cannotProve.map((line) => (
              <li key={line} className="flex gap-3 text-[16px] leading-snug">
                <Icon name="dash" size={16} className="mt-[3px] text-ink/50" />
                <span className="first-letter:uppercase">{line}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto border-t border-ink/20 pt-5 text-[13.5px] leading-relaxed text-ink/70">Printed, word for word, at the end of every verifier run.</p>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-line px-4 py-10 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-6">
        <Wordmark />
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
          {[...BAR_LINKS, ["/app/board", "Board"] as const, ["/app/ledger", "Your ledger"] as const].map(([href, label]) => (
            <li key={href}>
              <Link to={href} className="py-2 transition-colors hover:text-bone motion-reduce:transition-none">
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <p className="mt-8 max-w-3xl font-mono text-[11px] leading-relaxed text-muted">
        {RULE} {NO_GATEWAY}
      </p>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="landing min-h-svh bg-ink text-bone">
      <a href="#after-hero" className="sr-only z-50 rounded-full bg-bone px-4 py-2 font-mono text-[11px] tracking-[0.12em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip the animation
      </a>
      <main>
        <Hero />
        <div id="after-hero">
          <Facts />
          <Reference />
          <CheckIt />
          <Honesty />
        </div>
      </main>
      <Footer />
    </div>
  );
}
