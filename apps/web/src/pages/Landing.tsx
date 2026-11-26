import { Link } from "react-router-dom";
import { CalldataStrip } from "../components/CalldataStrip";
import { FactBlocks } from "../components/FactBlocks";
import { HeroBoard } from "../components/landing/HeroBoard";
import { pinnedFacts } from "../components/landing/pinnedFacts";
import { Wordmark } from "../components/Mark";
import { CARD, H2, Icon, MICRO, PANEL_TITLE, PRIMARY_SM, SECONDARY } from "../components/ui";
import { VerifyTerminal } from "../components/VerifyTerminal";
import { LIMITS, NO_GATEWAY, RULE } from "../lib/copy";

// The landing: what RemitWeft is, shown before it is told. A headline, one sentence, two ways in,
// and a small ledger drawn as threads that plays through its five stages. Under it: the three
// kinds of fact, how a reference rides in a payment, a real verifier run, and what it cannot prove.

const BAR_LINKS = [
  ["/app/demo", "Demo"],
  ["/app/verify", "Verify"],
  ["/app/how-it-works", "How it works"],
  ["/app/evidence", "Evidence"],
] as const;

/** One container and one gutter for the whole page, the same as the app's. */
const WRAP = "mx-auto w-full max-w-7xl px-4 sm:px-6";
/** The space between one section and the next. */
const SECTION = `${WRAP} pb-24 md:pb-32`;
/** The big rounded buttons of the hero. */
const HERO_BUTTON = "inline-flex min-h-14 items-center justify-center gap-3 rounded-full px-8 text-lg font-bold whitespace-nowrap transition-[background-color,border-color,box-shadow] duration-300 motion-reduce:transition-none";

function TopBar() {
  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex h-20 items-center px-4 sm:px-6 xl:h-24">
      <div aria-hidden="true" className="absolute inset-x-0 top-0 -z-10 h-28 bg-linear-to-b from-black from-65% to-transparent xl:h-32" />
      <div className="pointer-events-auto mx-auto flex w-full max-w-7xl items-center justify-between gap-4">
        <Link to="/" className="flex min-h-10 items-center rounded-xl" aria-label="RemitWeft, home">
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="max-md:hidden">
          <ul className="flex items-center gap-1 rounded-full border border-white/10 bg-black/60 p-1 shadow-2xl shadow-black/60 backdrop-blur-xl">
            {BAR_LINKS.map(([href, label]) => (
              <li key={href}>
                <Link to={href} className="inline-flex min-h-10 items-center rounded-full px-5 text-sm font-medium text-muted outline-offset-2 transition-colors duration-300 hover:text-bone motion-reduce:transition-none">
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <Link to="/app/demo" className={PRIMARY_SM}>
          Launch app
        </Link>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section aria-labelledby="hero-title" className={`${WRAP} grid grid-cols-1 items-center gap-x-16 gap-y-12 pt-28 pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,34rem)] xl:pt-36 md:pb-32`}>
      <div className="grid grid-cols-1 justify-items-start gap-6">
        <p className={MICRO}>Payment reconciliation for QUSDC on QIE</p>
        <h1 id="hero-title" className="text-[2.5rem] leading-[1.04] font-bold tracking-tighter text-bone sm:text-6xl xl:text-7xl">
          <span className="block">One payment.</span>
          <span className="block">Two&nbsp;invoices.</span>
          <span className="text-fade block">Paid needs&nbsp;proof.</span>
        </h1>
        <p className="max-w-lg text-lg leading-relaxed font-light text-pretty text-muted md:text-xl">
          RemitWeft compares what a treasury instructed with what settled on chain, and marks an invoice paid only when a reference in the payment or a treasury signature says so.
        </p>
        <div className="flex w-full flex-col gap-4 pt-2 sm:w-auto sm:flex-row">
          <Link to="/app/demo" className={`${HERO_BUTTON} bg-white text-black shadow-[0_0_30px_rgb(255_255_255/0.15)] hover:shadow-[0_0_40px_rgb(255_255_255/0.3)]`}>
            Open the demo
          </Link>
          <Link to="/app/verify" className={`${HERO_BUTTON} border border-white/10 bg-white/[0.04] text-bone backdrop-blur-md hover:border-white/25 hover:bg-white/[0.08]`}>
            Verify a report
          </Link>
        </div>
      </div>
      <HeroBoard />
    </section>
  );
}

function Facts() {
  return (
    <section aria-labelledby="facts-title" className={SECTION}>
      <h2 id="facts-title" className={`${H2} max-w-4xl`}>
        Three kinds of fact. <span className="text-fade">Never blended.</span>
      </h2>
      <FactBlocks className="mt-10 md:mt-12" />
    </section>
  );
}

function Reference() {
  return (
    <section aria-labelledby="ref-title" className={SECTION}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:items-end lg:gap-16">
        <h2 id="ref-title" className={H2}>
          The reference rides <span className="text-fade md:block">in the payment itself.</span>
        </h2>
        <p className="text-lg leading-relaxed font-light text-muted">
          QUSDC's transfer ignores bytes after its two arguments. The treasury appends a tag and the instruction's own id, and the payment names its invoice with no signature at all.
        </p>
      </div>
      <CalldataStrip className="mt-10 md:mt-12" />
    </section>
  );
}

function CheckIt() {
  return (
    <section aria-labelledby="check-title" className={`${SECTION} grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16`}>
      <div className="grid grid-cols-1 content-start justify-items-start gap-6">
        <h2 id="check-title" className={H2}>
          Check it yourself. <span className="text-fade md:block">Then break it.</span>
        </h2>
        <p className="max-w-md text-lg leading-relaxed font-light text-muted">
          The verifier re-reads every transfer from the chain, recomputes the references, recovers each signature and compares the report with the hash its owner anchored. Edit one number and it names the check that caught it.
        </p>
        <Link to="/app/verify" className={SECONDARY}>
          Verify a report
        </Link>
      </div>
      <VerifyTerminal />
    </section>
  );
}

function Honesty() {
  return (
    <section aria-labelledby="honest-title" className={SECTION}>
      <h2 id="honest-title" className={`${H2} max-w-4xl`}>
        What it proves. <span className="text-fade">And what it cannot.</span>
      </h2>
      <div className="mt-10 grid grid-cols-1 gap-6 md:mt-12 md:grid-cols-2">
        <div className={`${CARD} flex flex-col p-6 sm:p-8`}>
          <h3 className={PANEL_TITLE}>A verification proves</h3>
          <ul className="mt-6 mb-8 grid grid-cols-1 gap-4">
            {LIMITS.proves.map((line) => (
              <li key={line} className="flex gap-3 text-base leading-snug text-bone">
                <Icon name="check" size={16} className="mt-[3px]" />
                <span className="first-letter:uppercase">{line}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto border-t border-rule pt-6 text-sm leading-relaxed text-muted">Each is a check the verifier runs, and names when it fails.</p>
        </div>
        <div className={`${CARD} flex flex-col p-6 sm:p-8`}>
          <h3 className={PANEL_TITLE}>It cannot prove</h3>
          <ul className="mt-6 mb-8 grid grid-cols-1 gap-4">
            {LIMITS.cannotProve.map((line) => (
              <li key={line} className="flex gap-3 text-base leading-snug text-muted">
                <Icon name="dash" size={16} className="mt-[3px]" />
                <span className="first-letter:uppercase">{line}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto border-t border-rule pt-6 text-sm leading-relaxed text-muted">Printed, word for word, at the end of every verifier run.</p>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className={`${WRAP} grid grid-cols-1 gap-10 pb-16`}>
      {/* the pinned facts: constants of the spec and of this build, not readings */}
      <dl aria-label="Pinned facts" data-testid="pinned-facts" className="grid grid-cols-1 gap-x-12 border-b border-rule sm:grid-cols-2 lg:grid-cols-3">
        {pinnedFacts().map((fact) => (
          <div key={fact.label} className="flex min-h-14 items-center justify-between gap-6 border-t border-rule py-3">
            <dt className={MICRO}>{fact.label}</dt>
            <dd className={`text-right text-sm text-bone ${fact.asWritten ? "font-mono text-[12.5px]" : ""}`} translate={fact.asWritten ? "no" : undefined}>
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-6">
        <Wordmark />
        <ul className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-muted">
          {[...BAR_LINKS, ["/app/board", "Board"] as const, ["/app/ledger", "Your ledger"] as const].map(([href, label]) => (
            <li key={href}>
              <Link to={href} className="inline-flex min-h-10 items-center transition-colors hover:text-bone motion-reduce:transition-none">
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        {RULE} {NO_GATEWAY}
      </p>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="landing relative min-h-svh text-bone">
      <a href="#after-hero" className="sr-only z-50 rounded-xl bg-white px-4 py-2 text-sm font-bold text-black focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip the animation
      </a>
      <TopBar />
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
