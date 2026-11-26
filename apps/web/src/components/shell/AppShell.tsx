import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type PointerEvent } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { CHAIN_ID, QUSDC } from "@remitweft/core";
import { ANCHOR_NOT_DEPLOYED, TRUST_MEANING, TRUST_WORD, trustedAnchor, type TrustedAnchorInfo } from "../../lib/anchor";
import { checksum, shortHex } from "../../lib/format";
import { ImportDialog } from "../ImportDialog";
import { Wordmark } from "../Mark";
import { TrustMark } from "../TrustChip";
import { Icon, MICRO, PILL_SM, PRIMARY_SM, SECONDARY_SM } from "../ui";
import { NAV_GROUPS, currentHref, type NavItem } from "./nav";
import { ShellContext, type ImportHandler, type ImportOffer, type Shell, type ShellAnchor, type ShellMode } from "./ShellContext";
import { setRail, sidebarStore } from "./sidebar";
import { useWallet } from "./useWallet";
import { WalletDialog } from "./WalletDialog";

/** Laptop width, from which the sidebar is a sidebar (and can be the rail) and not a menu. */
const WIDE = "(min-width: 64rem)";
const isWide = () => window.matchMedia?.(WIDE)?.matches ?? true;

function isTyping(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return !["button", "checkbox", "radio", "range", "file", "submit", "reset"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

const shortcutText = () => (/mac|iphone|ipad/i.test(navigator.platform ?? "") ? "⌘B" : "Ctrl+B");

interface Tip {
  label: string | null;
  left: number;
  top: number;
  side: "right" | "below";
}

interface TipHandlers {
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

const FADE = "transition-opacity duration-200 motion-reduce:transition-none";

function NavLink({ item, current, tip }: { item: NavItem; current: string | undefined; tip: (label: string) => TipHandlers }) {
  return (
    <Link
      to={item.href}
      aria-label={item.label}
      aria-current={item.href === current ? "page" : undefined}
      {...tip(item.label)}
      className="flex min-h-10 items-center gap-3 overflow-hidden rounded-xl px-3 text-[15px] text-muted transition-colors hover:bg-raised/60 hover:text-bone motion-reduce:transition-none aria-[current=page]:bg-raised aria-[current=page]:text-bone lg:min-h-9"
    >
      <Icon name={item.icon} />
      <span className={`whitespace-nowrap ${FADE} lg:rail:opacity-0`}>{item.label}</span>
    </Link>
  );
}

/** What the top bar's pill says about the data on the page. */
function ModePill({ mode }: { mode: ShellMode }) {
  if (mode === "none") return null;
  const fixture = mode === "fixture";
  return (
    <span
      data-testid="mode-pill"
      data-mode={mode}
      title={fixture ? "Made-up transactions on a local chain. Not QIE mainnet." : "Read from QIE mainnet, chain 1990."}
      className={`${PILL_SM} border ${fixture ? "border-hint/45 text-hint" : "border-line bg-raised text-bone"}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${fixture ? "bg-hint" : "bg-chain"}`} />
      {fixture ? (
        <>
          <span className="max-sm:hidden">Local&nbsp;</span>fixture
        </>
      ) : (
        "Mainnet"
      )}
    </span>
  );
}

/** The account at the right of the top bar: connect, the wrong network, or the address. */
function WalletPill({ shell }: { shell: Shell }) {
  const { wallet, busy } = shell.wallet;
  if (wallet.state === "checking") return <span aria-hidden="true" className="skeleton h-9 w-28 rounded-full max-sm:w-9" />;
  if (wallet.state === "ready") {
    return (
      <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={`${SECONDARY_SM} normal-case! tracking-[0.02em]!`} aria-label={`Wallet ${wallet.address}, on QIE Mainnet`}>
        <span aria-hidden="true" className="size-1.5 rounded-full bg-chain" />
        <span translate="no">{shortHex(checksum(wallet.address), 4, 4)}</span>
      </button>
    );
  }
  if (wallet.state === "wrong-network") {
    return (
      <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={`${PILL_SM} border border-hint/45 text-hint hover:border-hint`}>
        <Icon name="alert" size={13} />
        <span className="max-sm:hidden">Wrong network</span>
      </button>
    );
  }
  return (
    <button type="button" data-testid="wallet-pill" onClick={shell.openWallet} className={SECONDARY_SM} aria-label="Connect wallet">
      <Icon name="wallet" size={13} className="sm:hidden" />
      <span className="max-sm:hidden">{busy === "connect" ? "Connecting…" : "Connect wallet"}</span>
    </button>
  );
}

/** Under the anchor's address: how it is trusted, in two words at most. With no registry, the address line says it all. */
const ANCHOR_SHORT: Record<TrustedAnchorInfo["trust"], string | null> = { pinned: "Pinned", configured: "Configured", "user-supplied": "Supplied by you", none: null };

/**
 * Pinned under the links: the facts every page stands on. They are constants, not live readings.
 * The anchor is the registry this build trusts (or, on a live ledger, the one that ledger is
 * anchored to), with how it is trusted; until there is one it says "not deployed yet".
 */
function Pinned({ anchor }: { anchor: ShellAnchor }) {
  return (
    <div className={`grid grid-cols-1 shrink-0 gap-2.5 border-t border-line px-3 pt-4 ${FADE} lg:rail:pointer-events-none lg:rail:opacity-0`}>
      <p className={`${MICRO} flex items-center gap-2 whitespace-nowrap`}>
        <span aria-hidden="true" className="size-1.5 rounded-full bg-chain" />
        QIE mainnet
      </p>
      <dl className="grid grid-cols-1 gap-1.5">
        {(
          [
            ["Chain id", String(CHAIN_ID)],
            ["Token", `QUSDC ${shortHex(checksum(QUSDC), 4, 4)}`],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 whitespace-nowrap">
            <dt className="text-[13px] text-muted">{k}</dt>
            <dd className="font-mono text-[11.5px] text-bone" translate="no">
              {v}
            </dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-3 whitespace-nowrap" data-testid="pinned-anchor" data-trust={anchor.trust} title={`${TRUST_WORD[anchor.trust]}. ${TRUST_MEANING[anchor.trust]}`}>
          <dt className="text-[13px] text-muted">Anchor</dt>
          <dd className="grid grid-cols-1 justify-items-end gap-1 font-mono text-[11.5px] text-bone">
            <span className="flex items-center gap-1.5" translate="no">
              <TrustMark kind={anchor.trust} className={anchor.trust === "none" ? "text-muted" : ""} />
              {anchor.address ? shortHex(checksum(anchor.address), 4, 4) : ANCHOR_NOT_DEPLOYED}
            </span>
            {anchor.unconfirmed ? (
              <span data-testid="pinned-unconfirmed" className="text-[9.5px] tracking-[0.14em] text-hint uppercase">Not confirmed</span>
            ) : ANCHOR_SHORT[anchor.trust] ? (
              <span className={`text-[9.5px] tracking-[0.14em] uppercase ${anchor.trust === "user-supplied" ? "text-hint" : "text-muted"}`}>{ANCHOR_SHORT[anchor.trust]}</span>
            ) : (
              <span className="sr-only">{TRUST_WORD[anchor.trust]}</span>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * The frame of every page after the landing: a sidebar with the pages in their groups and the
 * pinned facts under them; a top bar with what the page's data is (a local fixture, or mainnet),
 * "Import pain.001" and the wallet; and the page itself.
 *
 * From laptop width the sidebar can be a narrow rail of icons (the button at its head, or ⌘B). On a
 * phone it is a menu the top bar opens over the page; the page under it is inert, Escape closes it.
 */
export function AppShell() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const current = currentHref(pathname);
  const menuId = useId();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const menuButton = useRef<HTMLButtonElement>(null);
  const rail = useSyncExternalStore(sidebarStore.subscribe, sidebarStore.getSnapshot, sidebarStore.getServerSnapshot);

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

  const toggle = useCallback(() => setRail(!sidebarStore.getSnapshot()), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typeof event.key !== "string" || event.key.toLowerCase() !== "b") return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.defaultPrevented || isTyping(document.activeElement) || !isWide()) return;
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggle]);

  // The rail's tooltips: a link's name beside its icon, and what the toggle does under it.
  const [tip, setTip] = useState<Tip | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const hideTip = useCallback(() => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setTip(null), 100);
  }, []);
  const tipHandlers = useCallback(
    (label: string | null, side: Tip["side"]): TipHandlers => {
      const wanted = () => label === null || (sidebarStore.getSnapshot() && isWide());
      const show = (element: HTMLElement) => {
        clearTimeout(hideTimer.current);
        const box = element.getBoundingClientRect();
        setTip(side === "right" ? { label, side, left: box.right + 16, top: box.top + box.height / 2 } : { label, side, left: box.left, top: box.bottom + 8 });
      };
      return {
        onPointerEnter: (event) => {
          if (event.pointerType !== "touch" && wanted()) show(event.currentTarget);
        },
        onPointerLeave: hideTip,
        onFocus: (event) => {
          if (wanted() && event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
        },
        onBlur: hideTip,
      };
    },
    [hideTip],
  );
  const linkTip = useCallback((label: string) => tipHandlers(label, "right"), [tipHandlers]);
  useEffect(() => setTip(null), [pathname, rail]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpenOn(null);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    const wide = window.matchMedia?.(WIDE);
    const onWide = (event: MediaQueryListEvent) => {
      if (event.matches) setOpenOn(null);
    };
    wide?.addEventListener("change", onWide);
    return () => {
      document.removeEventListener("keydown", onKey);
      wide?.removeEventListener("change", onWide);
    };
  }, [open]);

  // A new page starts at its top.
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <ShellContext.Provider value={shell}>
      <div className="app min-h-svh bg-ink text-bone lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:transition-[grid-template-columns] lg:duration-200 lg:ease-[cubic-bezier(0.32,0.72,0,1)] lg:motion-reduce:transition-none lg:rail:grid-cols-[4rem_minmax(0,1fr)]">
        <a href="#main" className="sr-only z-50 rounded-full bg-bone px-4 py-2 font-mono text-[11px] tracking-[0.12em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
          Skip to the page
        </a>

        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-line px-4 sm:px-8 lg:col-start-2 lg:row-start-1 lg:border-l">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-ink/90 backdrop-blur-sm" />
          <button
            ref={menuButton}
            type="button"
            aria-expanded={open}
            aria-controls={menuId}
            onClick={() => setOpenOn(open ? null : pathname)}
            className="-ml-2 grid grid-cols-1 size-10 place-items-center rounded-lg text-bone lg:hidden"
          >
            <span className="sr-only">Menu</span>
            <Icon name={open ? "cross" : "menu"} size={20} />
          </button>
          <div className="lg:hidden lg:rail:block lg:rail:[animation:page-in_0.2s_ease-out_both] lg:motion-reduce:rail:[animation:none]">
            <Link to="/" className="flex min-h-10 items-center rounded-lg" aria-label="RemitWeft, home">
              <Wordmark compact />
            </Link>
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <ModePill mode={mode} />
            <button type="button" onClick={openImport} className={PRIMARY_SM} aria-label="Import pain.001">
              <Icon name="upload" size={13} />
              <span className="max-sm:hidden">Import pain.001</span>
            </button>
            <WalletPill shell={shell} />
          </div>
        </header>

        <aside
          id={menuId}
          data-open={open}
          className="fixed inset-x-0 top-16 bottom-0 z-20 hidden flex-col gap-4 overflow-hidden border-t border-line bg-ink px-4 pt-4 pb-5 data-[open=true]:flex sm:px-8 lg:sticky lg:top-0 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:flex lg:h-svh lg:border-t-0 lg:px-3 lg:pt-0 lg:pb-4"
        >
          <div className="hidden h-16 shrink-0 items-center gap-1.5 lg:flex">
            <button
              type="button"
              aria-label="Sidebar"
              aria-expanded={!rail}
              aria-controls={menuId}
              aria-keyshortcuts="Meta+B Control+B"
              onClick={toggle}
              {...tipHandlers(null, "below")}
              className="grid grid-cols-1 size-10 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-raised/60 hover:text-bone motion-reduce:transition-none"
            >
              <Icon name="panel" size={18} />
            </button>
            <div className={`-m-1.5 min-w-0 overflow-hidden p-1.5 transition-[opacity,visibility] duration-200 motion-reduce:transition-none lg:rail:invisible lg:rail:opacity-0`}>
              <Link to="/" className="flex min-h-10 items-center rounded-lg" aria-label="RemitWeft, home">
                <Wordmark />
              </Link>
            </div>
          </div>
          <div className="-mx-1.5 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-1">
            <nav aria-label="Main" className="grid grid-cols-1 content-start gap-5">
              {NAV_GROUPS.map((group) => (
                <div key={group.title} className="grid grid-cols-1 gap-1">
                  <div className="relative overflow-hidden">
                    <p className={`px-3 pb-2 font-mono text-[10.5px] tracking-[0.14em] whitespace-nowrap text-dim uppercase ${FADE} lg:rail:opacity-0`}>{group.title}</p>
                    <span aria-hidden="true" className={`absolute inset-x-1.5 top-1 hidden h-px bg-line opacity-0 lg:block ${FADE} lg:rail:opacity-100`} />
                  </div>
                  <ul className="grid grid-cols-1 gap-0.5">
                    {group.items.map((item) => (
                      <li key={item.href}>
                        <NavLink item={item} current={current} tip={linkTip} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          </div>
          <Pinned anchor={anchor ?? trustedAnchor()} />
        </aside>

        <main id="main" {...(open ? ({ inert: "" } as object) : {})} className="min-w-0 border-line px-4 pt-8 pb-16 sm:px-8 lg:col-start-2 lg:row-start-2 lg:border-l">
          <div className="mx-auto w-full max-w-[1320px]">
            <div key={pathname} className="page-in">
              <Outlet />
            </div>
            <footer className="mt-20 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-5 text-[13px] text-muted">
              <Link to="/app/how-it-works" className="inline-flex min-h-10 items-center transition-colors hover:text-bone motion-reduce:transition-none">
                How it works
              </Link>
              <Link to="/app/evidence" className="inline-flex min-h-10 items-center transition-colors hover:text-bone motion-reduce:transition-none">
                Evidence
              </Link>
              <p className="ml-auto max-w-xl text-[12.5px] leading-relaxed max-md:ml-0">RemitWeft never claims the QIE ISO 20022 gateway processed anything.</p>
            </footer>
          </div>
        </main>

        {tip === null ? null : (
          <div
            aria-hidden="true"
            data-testid="sidebar-tip"
            data-side={tip.side}
            key={`${tip.label ?? "toggle"}-${tip.top}`}
            style={{ left: tip.left, top: tip.top }}
            className="tip pointer-events-none fixed z-50 flex items-center gap-2.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[13px] whitespace-nowrap text-bone shadow-lg shadow-black/50"
          >
            {tip.label ?? (rail ? "Show sidebar" : "Hide sidebar")}
            {tip.label === null ? <kbd className="rounded border border-line bg-ink px-1.5 py-0.5 font-mono text-[10.5px] text-muted">{shortcutText()}</kbd> : null}
          </div>
        )}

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
