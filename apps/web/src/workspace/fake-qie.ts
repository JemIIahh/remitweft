/**
 * TEST SUPPORT ONLY (never imported by the app): a fake EIP-1193 wallet and a mutable fake QIE chain behind it.
 *
 * The wallet "sends" a transaction by recording it on the fake chain at the next block; the chain serves it through the
 * same fixture reader the local-fixture scenarios use. Nothing here talks to a network or holds a real key: the accounts
 * are the engine testkit's public, label-derived keys.
 */
import { decodeFunctionData, toFunctionSelector, type Account } from "viem";
import { QUSDC, ledgerIdOf, parseTransferCalldata, type Address, type Hex16, type Hex32 } from "@remitweft/core";
import { accounts } from "@remitweft/core/testkit";
import { fixtureReader, syntheticFixture, syntheticTx, type ChainFixture, type FixtureAnchor, type FixtureTx } from "@remitweft/chain";
import { fixturePort, type ChainPort } from "../engine/chain";
import { ANCHOR_WRITE_ABI, BIND_PAYER_ABI } from "../wallet/chain";
import type { Eip1193Provider } from "../wallet/signer";

const BIND_SELECTOR = toFunctionSelector("bindPayer(bytes32)");
const lc = <T extends string>(s: T): T => s.toLowerCase() as T;
const qty = (n: number) => "0x" + n.toString(16);

export interface SentTx {
  from: Address;
  to: Address;
  data: string;
  value: string | undefined;
  hash: Hex32;
}

export class FakeQie {
  head = 4_300_000;
  readonly txs: FixtureTx[] = [];
  readonly anchors = new Map<string, { verifier: Address; hashes: Record<string, Hex32>; latestSeq: number }>();
  /** contracts that "have code": a ReportAnchor must be listed to be anchored to */
  readonly contracts = new Set<Address>();
  /** payer -> the ledger it bound itself to (permanent), per contract */
  readonly bindings = new Map<string, Hex32>();
  readonly sent: SentTx[] = [];
  readonly requests: string[] = [];
  chainIdHex = "0x7c6";
  connected = false;
  /** the next wallet call of this kind is declined by the person */
  decline: "connect" | "send" | "sign" | null = null;
  /** the receipt looks missing for this many polls (a transaction that hasn't been mined yet) */
  hideForPolls = 0;
  /** blocks added on top of a transaction's block when it is mined (confirmations - 1) */
  depth = 3;
  /** mine nothing at all: the transaction never appears */
  neverMine = false;
  /** a wallet with no way to answer (e.g. locked): every request throws */
  broken = false;

  /** the account the wallet has selected when the person switched away from the signing account (see `switchAccount`) */
  private selected: Address | null = null;
  private readonly handlers = new Map<string, Set<() => void>>();

  constructor(readonly wallet: Account = accounts.treasury) {}

  /** the wallet's selected account */
  get address(): Address {
    return this.selected ?? (lc(this.wallet.address) as Address);
  }

  /**
   * The person picks another account in the wallet. Listeners hear "accountsChanged" like they would from a real wallet, unless
   * `emit: false` (a wallet or page that never tells us, so only a fresh read can notice).
   */
  switchAccount(to: Address, o: { emit?: boolean } = {}) {
    this.selected = lc(to) as Address;
    if (o.emit !== false) this.fire("accountsChanged");
  }

  /** the person picks another network in the wallet */
  switchChain(chainIdHex: string, o: { emit?: boolean } = {}) {
    this.chainIdHex = chainIdHex;
    if (o.emit !== false) this.fire("chainChanged");
  }

  private fire(event: string) {
    for (const h of [...(this.handlers.get(event) ?? [])]) h();
  }

  /** a payer wallet that has already bound itself to `ledgerId` on `verifier` */
  bind(verifier: Address, payer: Address, ledgerId: Hex32) {
    this.bindings.set(`${lc(verifier)}:${lc(payer)}`, lc(ledgerId) as Hex32);
  }

  /** a ReportAnchor that exists on the fake chain */
  deployAnchor(verifier: Address) {
    this.contracts.add(lc(verifier) as Address);
  }

  /** put a plain transfer on the chain, as if someone else sent it */
  addTransfer(a: { txHash: Hex32; from: Address; to: Address; value: bigint; /** the invoice reference carried in the calldata */ uetr?: Hex16; logIndex?: number; extraLogs?: Parameters<typeof syntheticTx>[0]["extraLogs"]; blockNumber?: number }) {
    const blockNumber = a.blockNumber ?? this.head - 5;
    this.txs.push(syntheticTx({ txHash: a.txHash, from: a.from, to: a.to, value: a.value, blockNumber, ...(a.uetr ? { uetr: a.uetr } : {}), ...(a.logIndex !== undefined ? { logIndex: a.logIndex } : {}), ...(a.extraLogs ? { extraLogs: a.extraLogs } : {}) }));
  }

  /** a confirmed transaction to some other contract: succeeded, emitted nothing */
  addNonTransfer(txHash: Hex32, to: Address) {
    const blockNumber = this.head - 5;
    const blockHash = ("0x" + "ab".repeat(32)) as Hex32;
    this.txs.push({
      txHash,
      receipt: { transactionHash: txHash, blockHash, blockNumber: qty(blockNumber), status: "0x1", from: this.address, to, logs: [] },
      tx: { hash: txHash, blockHash, blockNumber: qty(blockNumber), from: this.address, to, input: "0x" },
    });
  }

  fixture(): ChainFixture {
    const anchors: FixtureAnchor[] = [...this.contracts].map((verifier) => ({ verifier, ledgerId: ("0x" + "00".repeat(32)) as Hex32, hashes: {}, latestSeq: 0 }));
    for (const [ledgerId, a] of this.anchors) anchors.push({ verifier: a.verifier, ledgerId: ledgerId as Hex32, hashes: a.hashes, latestSeq: a.latestSeq });
    const payerBindings = [...this.bindings].map(([k, ledgerId]) => {
      const [verifier, payer] = k.split(":") as [Address, Address];
      return { verifier, payer, ledgerId };
    });
    return syntheticFixture({ headBlock: this.head, transactions: this.txs, anchors, ...(payerBindings.length > 0 ? { payerBindings } : {}) });
  }

  /** the chain as the app sees it: a ChainPort over the CURRENT state */
  port(): ChainPort {
    const now = () => fixturePort(this.fixture());
    return {
      chainId: () => now().chainId(),
      headBlock: () => now().headBlock(),
      readTransferEvent: (h, l) => now().readTransferEvent(h, l),
      readAnchor: (v, id, s) => now().readAnchor(v, id, s),
      kind: "live",
      trustedAnchor: null,
      readLatestSeq: (v, id) => now().readLatestSeq(v, id),
      readPayerLedger: (v, p) => now().readPayerLedger(v, p),
      fetchRaw: async (h) => {
        if (this.hideForPolls > 0) {
          this.hideForPolls -= 1;
          return { ok: false, code: "tx_not_found", detail: "not mined yet" };
        }
        return now().fetchRaw!(h);
      },
    };
  }

  /** the same data through the plain fixture reader (for assertions that bypass the app's wrapper) */
  reader() {
    return fixtureReader(this.fixture());
  }

  private mine(hash: Hex32, from: Address, to: Address, data: string) {
    if (this.neverMine) return;
    const blockNumber = this.head + 1;
    const toL = lc(to) as Address;
    if (toL === QUSDC) {
      const p = parseTransferCalldata(data);
      if (!p) throw new Error("fake wallet: this fake chain only understands transfer(address,uint256) to QUSDC");
      this.txs.push(syntheticTx({ txHash: hash, from, to: p.to, value: p.amount, blockNumber, input: data as `0x${string}` }));
    } else if (this.contracts.has(toL) && data.toLowerCase().startsWith(BIND_SELECTOR)) {
      const { args } = decodeFunctionData({ abi: BIND_PAYER_ABI, data: data as `0x${string}` });
      const [ledgerId] = args as [Hex32];
      const key = `${toL}:${lc(from)}`;
      const blockHash = ("0x" + "ce".repeat(32)) as Hex32;
      const ok = !this.bindings.has(key);
      if (ok) this.bindings.set(key, lc(ledgerId) as Hex32);
      this.txs.push({
        txHash: hash,
        receipt: { transactionHash: hash, blockHash, blockNumber: qty(blockNumber), status: ok ? "0x1" : "0x0", from, to: toL, logs: [] },
        tx: { hash, blockHash, blockNumber: qty(blockNumber), from, to: toL, input: data as `0x${string}` },
      });
    } else if (this.contracts.has(toL)) {
      const { args } = decodeFunctionData({ abi: ANCHOR_WRITE_ABI, data: data as `0x${string}` });
      const [salt, reportHash, seq] = args as [Hex32, Hex32, bigint];
      const ledgerId = lc(ledgerIdOf(from, salt)) as Hex32;
      const cur = this.anchors.get(ledgerId) ?? { verifier: toL, hashes: {}, latestSeq: 0 };
      const blockHash = ("0x" + "cd".repeat(32)) as Hex32;
      const ok = Number(seq) === cur.latestSeq + 1;
      if (ok) {
        cur.hashes[String(seq)] = lc(reportHash) as Hex32;
        cur.latestSeq = Number(seq);
        this.anchors.set(ledgerId, cur);
      }
      this.txs.push({
        txHash: hash,
        receipt: { transactionHash: hash, blockHash, blockNumber: qty(blockNumber), status: ok ? "0x1" : "0x0", from, to: toL, logs: [] },
        tx: { hash, blockHash, blockNumber: qty(blockNumber), from, to: toL, input: data as `0x${string}` },
      });
    } else {
      throw new Error(`fake wallet: unexpected recipient ${to}`);
    }
    this.head = blockNumber + this.depth;
  }

  readonly provider: Eip1193Provider = {
    on: (event, handler) => {
      const set = this.handlers.get(event) ?? new Set();
      set.add(handler);
      this.handlers.set(event, set);
    },
    removeListener: (event, handler) => void this.handlers.get(event)?.delete(handler),
    request: async ({ method, params }) => {
      this.requests.push(method);
      if (this.broken) throw new Error("wallet is locked");
      const p = (Array.isArray(params) ? params : []) as unknown[];
      switch (method) {
        case "eth_accounts":
          return this.connected ? [this.address] : [];
        case "eth_requestAccounts":
          if (this.decline === "connect") {
            this.decline = null;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          this.connected = true;
          return [this.address];
        case "eth_chainId":
          return this.chainIdHex;
        case "wallet_switchEthereumChain":
          this.chainIdHex = (p[0] as { chainId: string }).chainId;
          return null;
        case "eth_sendTransaction": {
          if (this.decline === "send") {
            this.decline = null;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          const tx = p[0] as { from: string; to: string; data: string; value?: string; chainId?: string };
          // what a real EIP-1193 wallet does: refuse a request that names another chain or an account it has not selected
          if (tx.chainId !== undefined && tx.chainId.toLowerCase() !== this.chainIdHex.toLowerCase()) {
            throw Object.assign(new Error("The transaction's chainId does not match the wallet's network."), { code: -32603 });
          }
          if (lc(tx.from) !== this.address) throw Object.assign(new Error("The requested account has not been authorized by the user."), { code: 4100 });
          const hash = ("0x" + (this.sent.length + 1).toString(16).padStart(64, "f")) as Hex32;
          this.sent.push({ from: lc(tx.from) as Address, to: lc(tx.to) as Address, data: tx.data, value: tx.value, hash });
          this.mine(hash, lc(tx.from) as Address, lc(tx.to) as Address, tx.data);
          return hash;
        }
        case "eth_signTypedData_v4": {
          if (this.decline === "sign") {
            this.decline = null;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          const t = JSON.parse(p[1] as string) as { types: Record<string, Array<{ name: string; type: string }>>; primaryType: string; domain: Record<string, unknown>; message: Record<string, unknown> };
          const { EIP712Domain: _d, ...types } = t.types;
          const message = Object.fromEntries(
            (types[t.primaryType] ?? []).map((f) => [f.name, f.type.startsWith("uint") && f.type !== "uint8" ? BigInt(t.message[f.name] as string) : f.type === "uint8" ? Number(t.message[f.name]) : t.message[f.name]]),
          );
          const domain = { ...t.domain, chainId: BigInt(t.domain.chainId as string | number) };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return (this.wallet as any).signTypedData({ domain, types, primaryType: t.primaryType, message });
        }
        default:
          throw new Error(`fake wallet: ${method} is not supported`);
      }
    },
  };
}

