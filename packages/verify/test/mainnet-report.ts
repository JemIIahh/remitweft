import { addEvents, createLedger, importBatch, toReport, type Address, type Hex32, type Report, type TransferEvent } from "@remitweft/core";
import { TEST_META, makeBatch, testLedgerConfig } from "@remitweft/core/testkit";

/**
 * A hand-made `mode: "mainnet"` report citing ONE real third-party QUSDC transfer (fixtures/mainnet/third-party-transfers.json):
 * 0.05 QUSDC, block 12181304, log 0. It is not a RemitWeft payment. Its ledger keys are public test keys and its verifier address
 * is a made-up address with no code on QIE: a live check must pass the transfer and fail the anchor with no_contract.
 */
export const REAL_TX = "0x13d3f44e91fbb3b85e42317e1f56b4018341ef7e0fcdd7f3b7a9c7161f2d8f9e" as Hex32;
export const REAL_FROM = "0x9fe8f5497180976fcefee773dd5778db73e01047" as Address;
export const REAL_TO = "0xef20188f9ab8e4eaf35e0b65c1386981f5ac039c" as Address;

export const realEvent = (): TransferEvent => ({
  chainId: 1990,
  token: "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
  txHash: REAL_TX,
  logIndex: 0,
  blockNumber: 12181304,
  blockHash: "0x8b2eee0f8f4f0bc04ea36e7f0b5e2408e24e1c8095a315be6866df11b7866bf0",
  from: REAL_FROM,
  to: REAL_TO,
  value: "50000",
});

export function mainnetSmokeReport(verifier?: Address): Report {
  const empty = createLedger(testLedgerConfig({ payers: [REAL_FROM], mode: "mainnet", ...(verifier ? { verifier } : {}) }));
  const batch = makeBatch(empty.cfg.ledger.id, "MSG-LIVE-SMOKE", [{ endToEndId: "INV-LIVE", amount: 50000n, creditor: REAL_TO, debtor: REAL_FROM }]);
  const state = addEvents(importBatch(empty, batch).state, [realEvent()]);
  return toReport(state, TEST_META);
}
