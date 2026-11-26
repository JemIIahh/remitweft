import type { IconName } from "../ui";

export interface NavItem {
  href: string;
  label: string;
  /** the name in the nav, where there is room for one or two words */
  short: string;
  icon: IconName;
  /** in the phone's dock: the four pages a person works in. The other two are in every page's foot. */
  dock: boolean;
}

/** Every page of the app, in the order of the nav. */
export const NAV: readonly NavItem[] = [
  { href: "/app/demo", label: "Judge path", short: "Demo", icon: "route", dock: true },
  { href: "/app/board", label: "Board", short: "Board", icon: "board", dock: true },
  { href: "/app/ledger", label: "Your ledger", short: "Ledger", icon: "ledger", dock: true },
  { href: "/app/verify", label: "Verify a report", short: "Verify", icon: "shield", dock: true },
  { href: "/app/how-it-works", label: "How it works", short: "How it works", icon: "book", dock: false },
  { href: "/app/evidence", label: "Evidence", short: "Evidence", icon: "layers", dock: false },
];

const HREFS = NAV.map((item) => item.href);

/** The link of the page you are on: the longest one that `pathname` is, or is under. */
export function currentHref(pathname: string): string | undefined {
  const path = pathname.replace(/\/+$/, "") || "/";
  return HREFS.filter((href) => path === href || path.startsWith(`${href}/`)).sort((a, b) => b.length - a.length)[0];
}
