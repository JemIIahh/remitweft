/**
 * Two wallet events close together start two reads of the wallet, and either may finish last. Only the newest read may write the
 * state: an older answer that arrives late must never put an account the wallet has already left back on screen.
 */
import { describe, expect, it } from "vitest";
import type { Address } from "@remitweft/core";
import { FakeQie } from "./fake-qie";
import { createWorkspace } from "./controller";

const A1 = "0x00000000000000000000000000000000000000b1" as Address;
const A2 = "0x00000000000000000000000000000000000000b2" as Address;
const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;

const settle = async (until: () => boolean) => {
  for (let i = 0; i < 200 && !until(); i++) await new Promise((r) => setTimeout(r, 0));
};

function racing() {
  const qie = new FakeQie();
  qie.deployAnchor(VERIFIER);
  let holdNext = false;
  let release: () => void = () => {};
  const base = qie.provider;
  const provider = {
    ...base,
    request: async (a: { method: string; params?: object | unknown[] }) => {
      if (a.method === "eth_accounts" && holdNext) {
        holdNext = false;
        const answer = await base.request(a); // the answer as it was when asked...
        await new Promise<void>((r) => (release = r)); // ...delivered only when the test says so
        return answer;
      }
      return base.request(a);
    },
  };
  const c = createWorkspace({
    provider: () => provider as unknown as typeof base,
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: [] }) },
    storage: null,
    trustedAnchor: { address: VERIFIER, trust: "configured" },
    sleep: async () => {},
    wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
    download: () => {},
    providerName: () => "Test wallet",
  });
  const account = () => {
    const w = c.getSnapshot().state.wallet;
    return "account" in w ? w.account : null;
  };
  return { qie, c, account, hold: () => (holdNext = true), release: () => release() };
}

describe("wallet reads are sequenced: the newest one wins", () => {
  it("an OLDER read that answers last does not overwrite the account the wallet moved to", async () => {
    const r = racing();
    expect((await r.c.getSnapshot().actions.connect()).ok).toBe(true);
    const stop = r.c.init();
    await settle(() => r.account() === r.qie.address);

    r.hold(); // the first event's read is slow
    r.qie.switchAccount(A1); // wallet moves to A1 (read 1: answered A1, held)
    r.qie.switchAccount(A2); // and on to A2 (read 2: answered A2 at once)
    await settle(() => r.account() === A2);
    expect(r.account()).toBe(A2);

    r.release(); // read 1 finally delivers its stale answer
    await new Promise((res) => setTimeout(res, 20));
    expect(r.account()).toBe(A2);
    stop();
  });

  it("accountsChanged then chainChanged back to back, the first read resolving last: the state is the newest account AND network, and the outstanding quote is dead", async () => {
    const r = racing();
    const actions = () => r.c.getSnapshot().actions;
    expect((await actions().connect()).ok).toBe(true);
    expect(actions().createLedger().ok).toBe(true);
    expect((await actions().useSample({ supplierName: "Kestrel Textiles Ltd", supplierWallet: "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71", lines: [{ id: "INV-1", amount: "1.00" }] })).ok).toBe(true);
    const original = r.qie.address;
    const q = actions().quoteBindPayer();
    expect(q.ok && q.quote.account).toBe(original);
    const stop = r.c.init();
    await settle(() => r.account() === original);

    r.hold(); // read 1 (for accountsChanged) answers late
    r.qie.switchAccount(A1); // event 1: accountsChanged, read 1 is asked now and answers {A1, QIE}
    r.qie.switchAccount(A2, { emit: false });
    r.qie.switchChain("0x1"); // event 2: chainChanged, read 2 answers {A2, chain 1}
    const wallet = () => r.c.getSnapshot().state.wallet;
    await settle(() => { const w = wallet(); return w.status === "connected" && !w.chainOk; });
    expect(wallet()).toMatchObject({ status: "connected", account: A2, chainId: 1, chainOk: false });

    r.release(); // the older read delivers {A1, QIE mainnet}: it must not be believed
    await new Promise((res) => setTimeout(res, 20));
    expect(wallet()).toMatchObject({ status: "connected", account: A2, chainId: 1, chainOk: false });

    // the quote the person was shown before any of this is dead: refused, nothing sent, even after the wallet is back where it was
    // (the wallet announces the way back too: the page now shows the original account on QIE again)
    r.qie.switchChain("0x7c6");
    r.qie.switchAccount(original);
    await settle(() => { const w = wallet(); return w.status === "connected" && w.chainOk && w.account === original; });
    expect(wallet()).toMatchObject({ status: "connected", account: original, chainId: 1990, chainOk: true });
    const res = await actions().bindPayer({ confirmed: true, ...(q.ok ? { quote: q.quote } : {}) });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
    stop();
  });
});
