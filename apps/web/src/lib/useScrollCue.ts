import { useEffect, useRef } from "react";

/**
 * For a row that scrolls sideways: marks it `data-more="true"` while there is more of it past its
 * right edge, so that the edge can fade (the `scroll-cue` class).
 */
export function useScrollCue<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      el.dataset.more = String(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resized?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      resized?.disconnect();
    };
  }, []);
  return ref;
}
