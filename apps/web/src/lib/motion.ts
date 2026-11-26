/** Whether the person has asked for less motion. Nothing moves on its own while this is true. */
export const prefersReducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/** The page's clock, in seconds: what a moment on the board is stamped with (a knot just tied, a pairing just refused). */
export const nowSeconds = () => (typeof performance === "undefined" ? 0 : performance.now() / 1000);
