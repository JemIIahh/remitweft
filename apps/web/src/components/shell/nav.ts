import type { IconName } from "../ui";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
}

/** Every page of the app, in the groups of the sidebar. */
export const NAV_GROUPS: ReadonlyArray<{ title: string; items: readonly NavItem[] }> = [
  { title: "Demo", items: [{ href: "/app/demo", label: "Judge path", icon: "route" }] },
  {
    title: "Ledger",
    items: [
      { href: "/app/board", label: "Board", icon: "board" },
      { href: "/app/ledger", label: "Your ledger", icon: "ledger" },
    ],
  },
  { title: "Verify", items: [{ href: "/app/verify", label: "Verify a report", icon: "shield" }] },
  {
    title: "Learn",
    items: [
      { href: "/app/how-it-works", label: "How it works", icon: "book" },
      { href: "/app/evidence", label: "Evidence", icon: "layers" },
    ],
  },
];

const HREFS = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href));

/** The link of the page you are on: the longest one that `pathname` is, or is under. */
export function currentHref(pathname: string): string | undefined {
  const path = pathname.replace(/\/+$/, "") || "/";
  return HREFS.filter((href) => path === href || path.startsWith(`${href}/`)).sort((a, b) => b.length - a.length)[0];
}
