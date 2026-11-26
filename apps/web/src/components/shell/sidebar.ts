// The app's sidebar is wide, or a narrow rail of icons. The choice is kept in the browser and is
// an attribute on <html>, so that the first paint already has it (index.html puts it back) and
// the look is all CSS (the `rail:` variant in styles/app.css).

const KEY = "remitweft.sidebar";
const listeners = new Set<() => void>();

const isRail = () => typeof document !== "undefined" && document.documentElement.dataset.sidebar === "rail";

export function setRail(rail: boolean): void {
  if (rail) document.documentElement.dataset.sidebar = "rail";
  else delete document.documentElement.dataset.sidebar;
  try {
    localStorage.setItem(KEY, rail ? "rail" : "wide");
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  for (const listener of listeners) listener();
}

export const sidebarStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: isRail,
  getServerSnapshot: () => false,
};
