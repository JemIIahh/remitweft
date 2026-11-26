/**
 * The ONE place that decides which engine the app talks to.
 * The lead swaps this line to `realEngine` (engine/real.ts) once packages/core, the chain reader and the
 * verifier are wired. Everything else imports `engine` from here.
 */
import type { EngineApi } from "./api";
import { mockEngine } from "./mock";

export const engine: EngineApi = mockEngine;
export * from "./api";
