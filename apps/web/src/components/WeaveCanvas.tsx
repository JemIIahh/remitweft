import { useEffect, useRef } from "react";
import { drawWeave, type WeaveModel } from "../art/weave";

/** Frames a second at most: the art is coarse, and more would only cost battery. */
const FPS = 24;

/** The art's clock, in seconds. Whoever stamps a moment for the art (a patch arriving) uses it. */
export const artNow = () => (typeof performance === "undefined" ? 0 : performance.now() / 1000);

/** The time handed to a builder when nothing may move: every transition has long finished. */
export const SETTLED = 1e6;

export interface WeaveSize {
  /** the buffer, in art pixels */
  w: number;
  h: number;
  /** CSS pixels one art pixel takes */
  cell: number;
}

/** Says what the cloth looks like at `t` seconds, for a buffer of `size`. */
export type WeaveBuilder = (size: WeaveSize, t: number) => WeaveModel;

export const prefersReducedMotion = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/**
 * A canvas that shows woven cloth, dithered. It holds one pixel per `cell` CSS pixels and the
 * browser scales it up with hard edges, so it is crisp on any screen and a frame is small.
 *
 * It runs only while it is on screen, the tab is in view and motion is welcome. With reduced
 * motion it draws one settled frame, and draws again only when what it shows changes.
 */
export function WeaveCanvas({
  build,
  cell = 3,
  animate = true,
  className,
  testId,
}: {
  build: WeaveBuilder;
  cell?: number;
  animate?: boolean;
  className?: string;
  testId?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const builder = useRef(build);
  const redraw = useRef<() => void>(() => {});
  builder.current = build;

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let buffer: { image: ImageData; pixels: Uint32Array; size: WeaveSize } | null = null;
    let frame = 0;
    let last = 0;
    let onScreen = true;

    const draw = () => {
      if (!buffer) return;
      const still = !animate || reduce?.matches;
      drawWeave(builder.current(buffer.size, still ? SETTLED : artNow()), buffer.size.w, buffer.size.h, still ? 0 : artNow(), buffer.pixels);
      context.putImageData(buffer.image, 0, 0);
    };
    redraw.current = draw;

    const size = () => {
      const { width, height } = canvas.getBoundingClientRect();
      const w = Math.max(8, Math.round(width / cell));
      const h = Math.max(8, Math.round(height / cell));
      if (buffer?.size.w === w && buffer.size.h === h) return;
      canvas.width = w;
      canvas.height = h;
      const image = context.createImageData(w, h);
      buffer = { image, pixels: new Uint32Array(image.data.buffer), size: { w, h, cell } };
      draw();
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < 1000 / FPS - 2) return;
      last = now;
      draw();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const run = () => {
      if (!animate || reduce?.matches || !onScreen || document.visibilityState !== "visible") {
        stop();
        draw();
        return;
      }
      if (frame === 0) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    };

    size();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(size);
    resized?.observe(canvas);
    const seen =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            onScreen = entry?.isIntersecting ?? true;
            run();
          });
    seen?.observe(canvas);
    document.addEventListener("visibilitychange", run);
    reduce?.addEventListener?.("change", run);
    run();

    return () => {
      stop();
      resized?.disconnect();
      seen?.disconnect();
      document.removeEventListener("visibilitychange", run);
      reduce?.removeEventListener?.("change", run);
    };
  }, [cell, animate]);

  // What it shows changed: a still canvas draws again; a running one picks it up on its next frame.
  useEffect(() => {
    redraw.current();
  }, [build]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-testid={testId}
      className={`block ${className ?? ""}`}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
