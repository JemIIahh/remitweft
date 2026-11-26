import { ChainError } from "./errors.js";

/** Thrown inside the transport for failures worth retrying (network down, 429, 5xx, garbage body, rate-limit style RPC errors). */
class TransientError extends Error {}

export interface TransportOptions {
  fetch: typeof fetch;
  retries: number;
  retryDelayMs: number;
  minIntervalMs: number;
  timeoutMs: number;
  cooldownMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface TransportStats {
  /** HTTP requests actually sent (retries included) */
  requests: number;
  retries: number;
  /** calls that failed for good after retries */
  failures: number;
}

const MAX_BACKOFF_MS = 5000;
const RATE_LIMIT_MESSAGE = /\brate\b|limit|too many|timed? ?out|busy|unavailable|try again|overload/i;
/** JSON-RPC codes that mean "slow down" or "node hiccup", not "your request is wrong". */
const TRANSIENT_RPC_CODES = new Set([-32005, -32603, 429]);

/** Serialises requests to one host and spaces them out: the QIE RPCs refuse bursts. */
class Gate {
  private tail: Promise<void> = Promise.resolve();
  private nextAt = 0;
  constructor(private readonly o: Pick<TransportOptions, "minIntervalMs" | "sleep" | "now">) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      const wait = this.nextAt - this.o.now();
      if (wait > 0) await this.o.sleep(wait);
      this.nextAt = this.o.now() + this.o.minIntervalMs;
      return fn();
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

/**
 * Plain JSON-RPC over fetch with, per RPC URL: one-request-at-a-time spacing, exponential backoff on transient errors,
 * and a short "down" cooldown once a URL has exhausted its retries (so a dead RPC does not eat retries on every event).
 */
export class RpcTransport {
  readonly stats: TransportStats = { requests: 0, retries: 0, failures: 0 };
  private nextId = 1;
  private readonly gates = new Map<string, Gate>();
  private readonly downUntil = new Map<string, number>();

  constructor(readonly urls: string[], private readonly o: TransportOptions) {}

  /** URLs not in cooldown; if every URL is cooling down, all of them (we still have to try something). */
  activeUrls(): string[] {
    const now = this.o.now();
    const up = this.urls.filter((u) => (this.downUntil.get(u) ?? 0) <= now);
    return up.length > 0 ? up : [...this.urls];
  }

  async call(url: string, method: string, params: unknown[]): Promise<unknown> {
    const gate = this.gates.get(url) ?? this.gates.set(url, new Gate(this.o)).get(url)!;
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await gate.run(() => this.once(url, method, params));
        this.downUntil.delete(url);
        return result;
      } catch (e) {
        if (!(e instanceof TransientError)) throw e; // a definite answer (e.g. execution reverted): not a node problem
        if (attempt >= this.o.retries) {
          this.stats.failures++;
          this.downUntil.set(url, this.o.now() + this.o.cooldownMs);
          throw new ChainError("rpc_unavailable", `${url} ${method}: ${e.message} (gave up after ${attempt + 1} attempt(s))`);
        }
        this.stats.retries++;
        await this.o.sleep(Math.min(this.o.retryDelayMs * 2 ** attempt, MAX_BACKOFF_MS));
      }
    }
  }

  private async once(url: string, method: string, params: unknown[]): Promise<unknown> {
    this.stats.requests++;
    let res: Response;
    try {
      res = await this.o.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
    } catch (e) {
      throw new TransientError(`network error: ${(e as Error)?.message ?? String(e)}`);
    }
    if (res.status === 429 || res.status === 408 || res.status >= 500) throw new TransientError(`HTTP ${res.status}`);
    if (!res.ok) throw new ChainError("rpc_unavailable", `${url} ${method}: HTTP ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new TransientError("response is not JSON");
    }
    if (typeof body !== "object" || body === null) throw new TransientError("response is not a JSON-RPC object");
    const b = body as { result?: unknown; error?: { code?: unknown; message?: unknown } };
    if (b.error) {
      const code = typeof b.error.code === "number" ? b.error.code : 0;
      const message = typeof b.error.message === "string" ? b.error.message : "unknown error";
      if (TRANSIENT_RPC_CODES.has(code) || RATE_LIMIT_MESSAGE.test(message)) throw new TransientError(`rpc error ${code}: ${message}`);
      throw new ChainError("rpc_unavailable", `${url} ${method}: rpc error ${code}: ${message}`, { code, message });
    }
    if (!("result" in b)) throw new TransientError("JSON-RPC response has neither result nor error");
    return b.result; // may legitimately be null (unknown tx)
  }
}
