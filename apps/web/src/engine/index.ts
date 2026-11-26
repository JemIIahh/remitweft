import { realEngine } from "./real";
import type { EngineApi } from "./api";

/** The one switch: the app talks to the real engine (packages/core + chain reader + verifier adapter). */
export const engine: EngineApi = realEngine;
export * from "./api";
