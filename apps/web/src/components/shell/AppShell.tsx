import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { CHAIN_ID, QUSDC } from "@remitweft/core";
import { NO_GATEWAY } from "../../lib/copy";
import { ANCHOR_NOT_DEPLOYED, TRUST_MEANING, TRUST_WORD, trustedAnchor, type TrustedAnchorInfo } from "../../lib/anchor";
import { checksum, shortHex } from "../../lib/format";
import { ImportDialog } from "../ImportDialog";
import { Wordmark } from "../Mark";
import { TrustMark } from "../TrustChip";
import { GLASS_PILL, Icon, MICRO, SECONDARY_SM } from "../ui";
import { NAV, currentHref, type NavItem } from "./nav";
import { ShellContext, type ImportHandler, type ImportOffer, type Shell, type ShellAnchor, type ShellMode } from "./ShellContext";
import { useWallet } from "./useWallet";
import { WalletDialog } from "./WalletDialog";

/** The track the nav's links sit in: one rounded pill of glass, floating over the page. */
const NAV_TRACK = "flex items-center gap-1 rounded-full border border-white/10 bg-black/60 p-1 shadow-2xl shadow-black/60 backdrop-blur-xl";
const NAV_LINK =
  "inline-flex min-h-10 items-center rounded-full border border-transparent px-4 text-sm font-medium whitespace-nowrap text-muted outline-offset-2 transition-colors duration-300 hover:text-bone motion-reduce:transition-none aria-[current=page]:border-white/20 aria-[current=page]:bg-white/10 aria-[current=page]:text-bone";

function NavLinks({ items, current }: { items: readonly NavItem[]; current: string | undefined }) {
  return (
    <>
      {items.map((item) => (
        <li key={item.href} className={item.dock ? "" : "max-sm:hidden"}>
          <Link to={item.href} aria-label={item.label} aria-current={item.href === current ? "page" : undefined} className={NAV_LINK}>
            {item.short}
          </Link>
        </li>
      ))}
    </>
  );
}

/** What the top bar's pill says about the data on the page. A fixture is never shown without it. */
function ModePill({ mode }: { mode: ShellMode }) {
  if (mode === "none") return null;
  const fixture = mode === "fixture";
  return (
    <span
      data-testid="mode-pill"
      data-mode={mode}
      title={fixture ? "Made-up transactions on a local chain. Not QIE mainnet." : "Read from QIE mainnet, chain 1990."}
      className={`${GLASS_PILL} ${fixture ? "text-hint" : ""}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${fixture ? "bg-hint" : "bg-chain"}`} />
      {fixture ? (
        <span>
          <span className="max-sm:hidden">Local </span>
          <span className="sm:lowercase">Fixture</span>
        </span>
      ) : (
        "Mainnet"
      )}
    </span>
  );
}

/** The account at the right of the top bar: connect, the wrong network, or the address. */
function WalletPill({ shell }: { shell: Shell }) {
  const { wallet, busy } = shell.wallet;
  if (wallet.state === "checking") return <span aria-hidden="true" className="skeleton h-10 w-32 rounded-full max-sm:w-10" />;
  if (wallet.state === "ready") {
    return (
      <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={`${GLASS_PILL} transition-colors duration-300 hover:border-white/30 motion-reduce:transition-none`} aria-label={`Wallet ${wallet.address}, on QIE Mainnet`}>
        <span aria-hidden="true" className="size-1.5 rounded-full bg-chain" />
        <span translate="no">{shortHex(checksum(wallet.address), 4, 4)}</span>
      </button>
    );
  }
  if (wallet.state === "wrong-network") {
    return (
      <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={`${GLASS_PILL} text-hint transition-colors duration-300 hover:border-white/30 motion-reduce:transition-none`}>
        <Icon name="alert" size={14} />
        <span className="max-sm:sr-only">Wrong network</span>
      </button>
    );
  }
  return (
    <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={`${SECONDARY_SM} max-sm:px-3`} aria-label="Connect wallet">
      <Icon name="wallet" size={14} className="sm:hidden" />
      <span className="max-sm:hidden">{busy === "connect" ? "Connecting…" : "Connect wallet"}</span>
    </button>
  );
}

/** Under the anchor's address: how it is trusted, in two words at most. With no registry, the address line says it all. */
const ANCHOR_SHORT: Record<TrustedAnchorInfo["trust"], string | null> = { pinned: "Pinned", configured: "Configured", "user-supplied": "Supplied by you", none: null };

/**
 * At the foot of every page: the facts every page stands on. They are constants, not live
 * readings. The anchor is the registry this build trusts (or, on a live ledger, the one that
 * ledger is anchored to), with how it is trusted; until there is one it says "not deployed yet".
 */
function Pinned({ anchor }: { anchor: ShellAnchor }) {
  const fact = "flex items-center gap-3 whitespace-nowrap";
  const value = "text-sm text-bone";
  return (
    <dl className="flex flex-wrap items-center gap-x-8 gap-y-3">
      <div className={fact}>
        <dt className={MICRO}>Network</dt>
        <dd className={`${value} flex items-center gap-2`}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-chain" />
          QIE mainnet
        </dd>
      </div>
      <div className={fact}>
        <dt className={MICRO}>Chain id</dt>
        <dd className={`${value} num`}>{CHAIN_ID}</dd>
      </div>
      <div className={fact}>
        <dt className={MICRO}>Token</dt>
        <dd className={value}>
          QUSDC{" "}
          <code translate="no" className="rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12px]">
            {shortHex(checksum(QUSDC), 4, 4)}
          </code>
        </dd>
      </div>
      <div className={fact} data-testid="pinned-anchor" data-trust={anchor.trust} title={`${TRUST_WORD[anchor.trust]}. ${TRUST_MEANING[anchor.trust]}`}>
        <dt className={MICRO}>Anchor</dt>
        <dd className={`${value} flex items-center gap-2`}>
          <TrustMark kind={anchor.trust} className={anchor.trust === "none" ? "text-muted" : ""} />
          {anchor.address ? (
            <code translate="no" className="rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12px]">
              {shortHex(checksum(anchor.address), 4, 4)}
            </code>
          ) : (
            <span className="text-muted">{ANCHOR_NOT_DEPLOYED}</span>
          )}
          {anchor.unconfirmed ? (
            <span data-testid="pinned-unconfirmed" className="text-xs font-medium text-hint">
              Not confirmed
            </span>
          ) : ANCHOR_SHORT[anchor.trust] ? (
            <span className={`text-xs font-medium ${anchor.trust === "user-supplied" ? "text-hint" : "text-muted"}`}>{ANCHOR_SHORT[anchor.trust]}</span>
          ) : (
            <span className="sr-only">{TRUST_WORD[anchor.trust]}</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

/**
 * The frame of every page after the landing: a bar that floats over the void (the mark, the pages
 * in one pill of glass, and at its right what the page's data is, "Import pain.001" and the
 * wallet), the page itself, and at its foot the pinned facts.
 *
 * Narrower than a laptop, the pages move to a pill that floats at the foot of the screen.
 */
export function AppShell() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const current = currentHref(pathname);

  const [mode, setMode] = useState<ShellMode>("none");
  const [importOpen, setImportOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [anchor, setAnchor] = useState<ShellAnchor | null>(null);
  const importHandler = useRef<ImportHandler | null>(null);
  const wantImport = useRef(false);
  const wallet = useWallet();

  const [offer, setOffer] = useState<ImportOffer>({});
  const setImportHandler = useCallback((handler: ImportHandler | null, next?: ImportOffer) => {
    importHandler.current = handler;
    setOffer(handler && next ? next : {});
    // "Import" was pressed on a page with no ledger: the board has one, and has just arrived.
    if (handler && wantImport.current) {
      wantImport.current = false;
      setImportOpen(true);
    }
  }, []);
  const openImport = useCallback(() => {
    if (importHandler.current) setImportOpen(true);
    else {
      wantImport.current = true;
      navigate("/app/board");
    }
  }, [navigate]);
  const openWallet = useCallback(() => setWalletOpen(true), []);
  const shell = useMemo<Shell>(() => ({ mode, setMode, setImportHandler, openImport, wallet, openWallet, setAnchor }), [mode, setImportHandler, openImport, wallet, openWallet]);

  // A new page starts at its top.
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <ShellContext.Provider value={shell}>
      <div className="app relative min-h-svh text-bone">
        <a href="#main" className="sr-only z-50 rounded-xl bg-white px-4 py-2 text-sm font-bold text-black focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
          Skip to the page
        </a>

        <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex h-20 items-center px-4 sm:px-6 xl:h-24">
          {/* the page fades out under the bar as it scrolls beneath it */}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 -z-10 h-28 bg-linear-to-b from-black from-65% to-transparent xl:h-32" />
          <div className="pointer-events-auto mx-auto flex w-full max-w-7xl items-center justify-between gap-3">
            <Link to="/" className="flex min-h-10 items-center rounded-xl" aria-label="RemitWeft, home">
              <Wordmark compact />
            </Link>
            <nav aria-label="Main" className="max-xl:hidden">
              <ul className={NAV_TRACK}>
                <NavLinks items={NAV} current={current} />
              </ul>
            </nav>
            <div className="flex min-w-0 items-center gap-2">
              <ModePill mode={mode} />
              <button type="button" onClick={openImport} className={`${SECONDARY_SM} max-sm:px-3`} aria-label="Import pain.001">
                <Icon name="upload" size={14} />
                <span className="max-sm:hidden">Import pain.001</span>
              </button>
              <WalletPill shell={shell} />
            </div>
          </div>
        </header>

        <main id="main" className="relative z-10 mx-auto w-full max-w-7xl px-4 pt-24 pb-32 sm:px-6 xl:pt-32 xl:pb-12">
          <div key={pathname} className="page-in">
            <Outlet />
          </div>
          <footer className="mt-16 grid grid-cols-1 gap-6 border-t border-rule pt-8">
            <Pinned anchor={anchor ?? trustedAnchor()} />
            <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm text-muted">
              <Link to="/app/how-it-works" className="inline-flex min-h-10 items-center transition-colors hover:text-bone motion-reduce:transition-none">
                How it works
              </Link>
              <Link to="/app/evidence" className="inline-flex min-h-10 items-center transition-colors hover:text-bone motion-reduce:transition-none">
                Evidence
              </Link>
              <p className="ml-auto max-w-xl leading-relaxed max-md:ml-0">{NO_GATEWAY}</p>
            </div>
          </footer>
        </main>

        {/* narrower than a laptop: the pages, in a pill that floats at the foot of the screen */}
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pt-10 pb-[max(1rem,env(safe-area-inset-bottom))] xl:hidden">
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-t from-black via-black/80 to-transparent" />
          <nav aria-label="Main" className="pointer-events-auto max-w-full">
            <ul className={NAV_TRACK}>
              <NavLinks items={NAV} current={current} />
            </ul>
          </nav>
        </div>

        <ImportDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          sampleXml={offer.sampleXml}
          {...(offer.extra ? { extra: offer.extra } : {})}
          onImport={(xml, opts) => (importHandler.current ? importHandler.current(xml, opts) : Promise.resolve({ ok: false as const, error: "No ledger is open on this page." }))}
        />
        <WalletDialog open={walletOpen} onClose={() => setWalletOpen(false)} wallet={wallet} fixture={mode !== "mainnet"} />
      </div>
    </ShellContext.Provider>
  );
}
