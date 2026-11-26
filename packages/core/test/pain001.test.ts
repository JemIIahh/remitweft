import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MAX_PAIN001_CHARS, PAIN001_NAMESPACE, Pain001Error, batchIdOf, deriveUetr, instructionHashOf, invoiceKeyOf, parseDecimalAmount, parsePain001,
  type Hex32, type Pain001ErrorCode, type ParsePain001Options,
} from "../src/index.js";
import { PAYER, SUPPLIER, TEST_SALT, freshLedger, usdc } from "../src/testkit.js";

const ledgerId = freshLedger().cfg.ledger.id;
const opts = { ledgerId, source: "uploaded" as const };
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/sample/${name}`, import.meta.url)), "utf8");

// ---- a tiny XML builder so every test states only what it changes ------------------------------------------

interface Tx { e2e?: string; instr?: string | null; uetr?: string | null; amt?: string; noAmt?: boolean; ccy?: string | null; name?: string | null; wallet?: string | null; extra?: string }
const UETR_1 = "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10";
const UETR_2 = "9d2e4c71-1a6b-4f38-8e05-7b3a2c9d4e21";

function tx(o: Tx = {}): string {
  const e2e = o.e2e ?? "INV-1";
  return `<CdtTrfTxInf><PmtId>${o.instr === null ? "" : `<InstrId>${o.instr ?? "INSTR-1"}</InstrId>`}${e2e === "" ? "" : `<EndToEndId>${e2e}</EndToEndId>`}${
    o.uetr === null ? "" : `<UETR>${o.uetr ?? UETR_1}</UETR>`}</PmtId><Amt>${
    o.noAmt ? "" : `<InstdAmt${o.ccy === null ? "" : ` Ccy="${o.ccy ?? "QUSDC"}"`}>${o.amt ?? "50"}</InstdAmt>`}${o.extra ?? ""}</Amt>${
    o.name === null ? "" : `<Cdtr><Nm>${o.name ?? "Acme"}</Nm></Cdtr>`}${
    o.wallet === null ? "" : `<CdtrAcct><Id><Othr><Id>${o.wallet ?? SUPPLIER}</Id></Othr></Id></CdtrAcct>`}</CdtTrfTxInf>`;
}

interface File {
  ns?: string | null; msgId?: string | null; pmtInfId?: string | null; txs?: string[]; hdrCount?: string | null; hdrSum?: string | null;
  pmtCount?: string | null; pmtSum?: string | null; debtor?: string | null; pmtInfs?: string[]; pre?: string; root?: string; prefix?: string;
}
function file(o: File = {}): string {
  const pmtInf = `<PmtInf>${o.pmtInfId === null ? "" : `<PmtInfId>${o.pmtInfId ?? "PMT-1"}</PmtInfId>`}${
    o.pmtCount == null ? "" : `<NbOfTxs>${o.pmtCount}</NbOfTxs>`}${o.pmtSum == null ? "" : `<CtrlSum>${o.pmtSum}</CtrlSum>`}${
    o.debtor === null ? "" : `<DbtrAcct><Id><Othr><Id>${o.debtor ?? PAYER}</Id></Othr></Id></DbtrAcct>`}${(o.txs ?? [tx()]).join("")}</PmtInf>`;
  const root = o.root ?? "Document";
  const nsAttr = o.ns === null ? "" : ` xmlns="${o.ns ?? PAIN001_NAMESPACE}"`;
  let body = `<${root}${nsAttr}><CstmrCdtTrfInitn><GrpHdr>${o.msgId === null ? "" : `<MsgId>${o.msgId ?? "MSG-1"}</MsgId>`}<CreDtTm>2026-11-26T09:00:00Z</CreDtTm>${
    o.hdrCount == null ? "" : `<NbOfTxs>${o.hdrCount}</NbOfTxs>`}${o.hdrSum == null ? "" : `<CtrlSum>${o.hdrSum}</CtrlSum>`}</GrpHdr>${
    (o.pmtInfs ?? [pmtInf]).join("")}</CstmrCdtTrfInitn></${root}>`;
  if (o.prefix) {
    // prefix every element name, then declare the prefix on the root instead of a default namespace
    body = body.replace(/<(\/?)([A-Za-z])/g, `<$1${o.prefix}:$2`).replace(`<${o.prefix}:${root}`, `<${o.prefix}:${root} xmlns:${o.prefix}="${o.ns ?? PAIN001_NAMESPACE}"`);
    body = body.replace(` xmlns="${o.ns ?? PAIN001_NAMESPACE}"`, "");
  }
  return (o.pre ?? '<?xml version="1.0" encoding="UTF-8"?>') + body;
}

function rejects(xml: string, code: Pain001ErrorCode, o: ParsePain001Options = opts): Pain001Error {
  try {
    parsePain001(xml, o);
  } catch (e) {
    expect(e).toBeInstanceOf(Pain001Error);
    expect((e as Pain001Error).code).toBe(code);
    return e as Pain001Error;
  }
  throw new Error(`expected Pain001Error(${code}), but the file parsed`);
}

describe("parsePain001: valid files", () => {
  it("parses the two-equal-invoices fixture exactly", () => {
    const { batch, warnings } = parsePain001(fixture("two-equal-invoices.xml"), { ledgerId, source: "sample" });
    expect(warnings).toEqual([]);
    expect(batch.msgId).toBe("RWFT-SAMPLE-0001");
    expect(batch.version).toBe("pain.001.001.09");
    expect(batch.source).toBe("sample");
    expect(batch).not.toHaveProperty("gatewayRecordId");
    expect(batch.instructions.map((i) => i.endToEndId)).toEqual(["INV-A", "INV-B"]);
    for (const i of batch.instructions) {
      expect(i.amount).toBe("50000000");
      expect(i.currency).toBe("QUSDC");
      expect(i.uetrOrigin).toBe("file");
      expect(i.debtorWallet).toBe(PAYER);
      expect(i.creditorWallet).toBe(SUPPLIER);
      expect(i.creditorName).toBe("Acme Supplies Ltd");
      expect(i.pmtInfId).toBe("PMT-SAMPLE-1");
      expect(i.invoiceKey).toBe(invoiceKeyOf(ledgerId, "RWFT-SAMPLE-0001", "PMT-SAMPLE-1", i.endToEndId));
      expect(i.instructionHash).toBe(instructionHashOf(i));
    }
    expect(batch.instructions[0]?.uetr).toBe("0x3f1b6a528c0e4d7a9b215e4c7d0a1f10");
    expect(batch.instructions[0]?.instrId).toBe("INSTR-A");
    expect(batch.instructions[0]?.invoiceKey).not.toBe(batch.instructions[1]?.invoiceKey);
    expect(batch.batchId).toBe(batchIdOf(batch.msgId, batch.instructions.map((i) => i.instructionHash)));
  });

  it("parses the partial-payments fixture (one invoice INV-P of 50 QUSDC)", () => {
    const { batch } = parsePain001(fixture("partial-payments.xml"), { ledgerId, source: "sample" });
    expect(batch.instructions).toHaveLength(1);
    expect(batch.instructions[0]).toMatchObject({ endToEndId: "INV-P", amount: "50000000", uetrOrigin: "file", creditorWallet: SUPPLIER, debtorWallet: PAYER });
  });

  it("both fixtures carry the 'not processed by the gateway' banner", () => {
    for (const f of ["two-equal-invoices.xml", "partial-payments.xml"]) {
      expect(fixture(f)).toContain("SAMPLE instruction file for RemitWeft local fixtures. NOT processed by the QIE ISO 20022 gateway.");
    }
  });

  it("the invoice key depends on the ledger", () => {
    const a = parsePain001(file(), opts).batch.instructions[0]?.invoiceKey;
    const other = freshLedger({ salt: ("0x" + "77".repeat(32)) as Hex32 }).cfg.ledger.id;
    const b = parsePain001(file(), { ledgerId: other, source: "uploaded" }).batch.instructions[0]?.invoiceKey;
    expect(a).not.toBe(b);
  });

  it("does not trust the XML for wallet case: checksummed addresses are accepted and lowercased", () => {
    const sum = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    const { batch } = parsePain001(file({ txs: [tx({ wallet: sum })], debtor: sum }), opts);
    expect(batch.instructions[0]?.creditorWallet).toBe(sum.toLowerCase());
    expect(batch.instructions[0]?.debtorWallet).toBe(sum.toLowerCase());
  });

  it("accepts a prefixed namespace, an XML declaration, comments and a BOM", () => {
    const xml = "﻿" + file({ prefix: "p", pre: '<?xml version="1.0"?><!-- hello -->' });
    expect(xml).toContain("<p:Document");
    expect(parsePain001(xml, opts).batch.instructions).toHaveLength(1);
  });

  it("is order independent for batchId and keeps document order for instructions", () => {
    const a = tx({ e2e: "A", uetr: UETR_1, instr: "IA" });
    const b = tx({ e2e: "B", uetr: UETR_2, instr: "IB" });
    const ab = parsePain001(file({ txs: [a, b] }), opts).batch;
    const ba = parsePain001(file({ txs: [b, a] }), opts).batch;
    expect(ab.batchId).toBe(ba.batchId);
    expect(ab.instructions.map((i) => i.endToEndId)).toEqual(["A", "B"]);
    expect(ba.instructions.map((i) => i.endToEndId)).toEqual(["B", "A"]);
  });

  it("validates NbOfTxs and CtrlSum when present and accepts them when right", () => {
    const xml = file({ txs: [tx({ e2e: "A", uetr: UETR_1, amt: "10.5" }), tx({ e2e: "B", uetr: UETR_2, amt: "0.000001" })], hdrCount: "2", hdrSum: "10.500001", pmtCount: "2", pmtSum: "10.500001" });
    expect(parsePain001(xml, opts).batch.instructions.map((i) => i.amount)).toEqual(["10500000", "1"]);
  });

  it("allows the same EndToEndId under two different PmtInf blocks", () => {
    const inf = (id: string, uetr: string) => `<PmtInf><PmtInfId>${id}</PmtInfId><DbtrAcct><Id><Othr><Id>${PAYER}</Id></Othr></Id></DbtrAcct>${tx({ e2e: "SAME", uetr })}</PmtInf>`;
    const { batch } = parsePain001(file({ pmtInfs: [inf("P1", UETR_1), inf("P2", UETR_2)] }), opts);
    expect(batch.instructions).toHaveLength(2);
    expect(new Set(batch.instructions.map((i) => i.invoiceKey)).size).toBe(2);
  });
});

describe("parsePain001: UETR", () => {
  it("derives the UETR from InstrId when the file has none, labels it derived and warns", () => {
    const { batch, warnings } = parsePain001(file({ txs: [tx({ uetr: null, instr: "INSTR-1" })] }), opts);
    const i = batch.instructions[0];
    expect(i?.uetr).toBe(deriveUetr(1990, "INSTR-1"));
    expect(i?.uetr).toBe("0x1a9bf447aeb45f11a501e747028260a2");
    expect(i?.uetrOrigin).toBe("derived");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/derived/);
  });

  it("falls back to EndToEndId when there is no InstrId either", () => {
    const { batch, warnings } = parsePain001(file({ txs: [tx({ uetr: null, instr: null, e2e: "E2E-9" })] }), opts);
    expect(batch.instructions[0]?.uetr).toBe(deriveUetr(1990, "E2E-9"));
    expect(batch.instructions[0]).not.toHaveProperty("instrId");
    expect(warnings[0]).toMatch(/EndToEndId/);
  });

  it("an uppercase file UETR is accepted and lowercased", () => {
    const { batch } = parsePain001(file({ txs: [tx({ uetr: UETR_1.toUpperCase() })] }), opts);
    expect(batch.instructions[0]?.uetr).toBe("0x3f1b6a528c0e4d7a9b215e4c7d0a1f10");
  });

  it.each([["not-a-uuid"], ["3f1b6a528c0e4d7a9b215e4c7d0a1f10"], ["3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f1"], ["00000000-0000-0000-0000-000000000000"], ["3f1b6a5-28c0e-4d7a-9b21-5e4c7d0a1f10"]])(
    "rejects the invalid UETR %s",
    (u) => void rejects(file({ txs: [tx({ uetr: u })] }), "uetr_invalid"),
  );

  it("rejects two instructions with the same UETR", () => {
    rejects(file({ txs: [tx({ e2e: "A", uetr: UETR_1 }), tx({ e2e: "B", uetr: UETR_1 })] }), "duplicate_uetr");
    rejects(file({ txs: [tx({ e2e: "A", uetr: null, instr: "SAME" }), tx({ e2e: "B", uetr: null, instr: "SAME" })] }), "duplicate_uetr");
  });
});

describe("parsePain001: amounts (string math only)", () => {
  const amountOf = (s: string) => parsePain001(file({ txs: [tx({ amt: s })] }), opts).batch.instructions[0]?.amount;

  it.each([
    ["50", "50000000"], ["50.5", "50500000"], ["50.50", "50500000"], ["50.123456", "50123456"], ["0.000001", "1"], ["0.5", "500000"],
    ["00050", "50000000"], ["50.000000", "50000000"], ["123456789012345678", "123456789012345678000000"],
  ])("accepts %s -> %s base units", (s, units) => expect(amountOf(s)).toBe(units));

  it("rejects more than 6 fraction digits", () => {
    rejects(file({ txs: [tx({ amt: "50.1234567" })] }), "amount_precision");
    rejects(file({ txs: [tx({ amt: "50.0000000" })] }), "amount_precision");
  });

  it.each([["1e3"], ["1E3"], ["5e-1"], ["-5"], ["+5"], ["5."], [".5"], ["abc"], ["5 0"], ["5,5"], ["0x10"], ["NaN"], ["Infinity"], ["1_000"], ["5.5.5"], ["٥٠"]])(
    "rejects the junk amount %s",
    (s) => void rejects(file({ txs: [tx({ amt: s })] }), "amount_invalid"),
  );

  it("rejects zero and an empty amount", () => {
    rejects(file({ txs: [tx({ amt: "0" })] }), "amount_zero");
    rejects(file({ txs: [tx({ amt: "0.000000" })] }), "amount_zero");
    rejects(file({ txs: [tx({ amt: "" })] }), "empty_field");
  });

  it("rejects amounts above the sanity cap", () => {
    rejects(file({ txs: [tx({ amt: "1" + "0".repeat(30) })] }), "amount_out_of_range");
    rejects(file({ txs: [tx({ amt: "9".repeat(41) })] }), "amount_out_of_range");
  });

  it("requires the currency QUSDC", () => {
    rejects(file({ txs: [tx({ ccy: "USDC" })] }), "currency_unsupported");
    rejects(file({ txs: [tx({ ccy: "usd" })] }), "currency_unsupported");
    rejects(file({ txs: [tx({ ccy: null })] }), "currency_unsupported");
  });

  it("parseDecimalAmount is exported and consistent", () => {
    expect(parseDecimalAmount("12.5")).toBe(usdc("12.5"));
    expect(() => parseDecimalAmount("0")).toThrow(Pain001Error);
    expect(parseDecimalAmount("0", { allowZero: true })).toBe(0n);
  });
});

describe("parsePain001: hostile and malformed input", () => {
  it("rejects any DOCTYPE or ENTITY (XXE), whatever its shape", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]>` + file({ pre: "" });
    expect(rejects(xxe, "doctype_forbidden").message).toMatch(/DOCTYPE/);
    rejects(`<!DOCTYPE foo>` + file({ pre: "" }), "doctype_forbidden");
    rejects(`<!doctype foo>` + file({ pre: "" }), "doctype_forbidden");
    rejects(`<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]>` + file({ pre: "" }), "doctype_forbidden");
    rejects(file({ pre: '<?xml version="1.0"?><!  DOCTYPE x>' }), "doctype_forbidden");
  });

  it("rejects undefined, HTML-only and malformed entity references instead of passing them through as text", () => {
    rejects(file({ msgId: "&xxe;" }), "bad_entity");
    rejects(file({ msgId: "caf&eacute;" }), "bad_entity");
    rejects(file({ msgId: "&copy;" }), "bad_entity");
    rejects(file({ msgId: "&nbsp;" }), "bad_entity");
    rejects(file({ msgId: "&AMP;" }), "bad_entity"); // names are case-sensitive
    rejects(file({ msgId: "&#;" }), "bad_entity");
    rejects(file({ msgId: "&#x;" }), "bad_entity");
    rejects(file({ msgId: "&#12345678;" }), "bad_entity");
    // the same refusal applies to every decoded field, not just MsgId
    rejects(file({ pmtInfId: "&nbsp;" }), "bad_entity");
    rejects(file({ txs: [tx({ e2e: "&copy;" })] }), "bad_entity");
    rejects(file({ txs: [tx({ instr: "&xxe;" })] }), "bad_entity");
    rejects(file({ txs: [tx({ name: "Acme &nbsp; Ltd" })] }), "bad_entity");
  });

  it("a bare ampersand or an unterminated reference is refused (by the XML well-formedness check or by the decoder)", () => {
    for (const msgId of ["A & B", "&amp", "&", "a&b"]) {
      let code = "";
      try {
        parsePain001(file({ msgId }), opts);
      } catch (e) {
        code = (e as Pain001Error).code;
      }
      expect(["xml_malformed", "bad_entity"], msgId).toContain(code);
    }
  });

  it("decodes numeric character references like every other XML reader, and refuses non-characters", () => {
    const i = parsePain001(file({ msgId: "M&#65;&#x42;", txs: [tx({ e2e: "&#x20AC;&amp;&lt;&gt;&quot;&apos;" })] }), opts).batch.instructions[0];
    expect(i?.msgId).toBe("MAB");
    expect(i?.endToEndId).toBe("\u20AC&<>\"'");
    // not XML characters at all (and not in the forbidden-character classes): the reference itself is the problem
    for (const bad of ["&#xD800;", "&#xDFFF;", "&#xFFFE;", "&#xFFFF;", "&#x110000;"]) {
      rejects(file({ msgId: `x${bad}y` }), "bad_entity");
    }
    // control characters are legal XML but forbidden in our fields (see the forbidden-character suite)
    for (const bad of ["&#0;", "&#1;", "&#8;", "&#xB;", "&#9;", "&#10;", "&#13;"]) {
      rejects(file({ msgId: `x${bad}y` }), "forbidden_character");
    }
    // astral characters are fine
    expect(parsePain001(file({ msgId: "d&#x1F642;e" }), opts).batch.msgId).toBe("d\u{1F642}e");
  });

  it("a comment may contain anything except a forbidden declaration, and is ignored by the parser", () => {
    expect(parsePain001(file({ pre: '<?xml version="1.0"?><!-- Smith & Sons & co &nbsp; <MsgId>FAKE</MsgId> -->' }), opts).batch.msgId).toBe("MSG-1");
    expect(parsePain001(file().replace("<GrpHdr>", "<!-- <EndToEndId>FAKE</EndToEndId> --><GrpHdr>"), opts).batch.instructions[0]?.endToEndId).toBe("INV-1");
  });

  it("rejects a wrong namespace, an unsupported pain.001 version and a wrong root", () => {
    rejects(file({ ns: "urn:evil" }), "wrong_namespace");
    rejects(file({ ns: null }), "wrong_namespace");
    rejects(file({ ns: "urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" }), "unsupported_version");
    rejects(file({ ns: "urn:iso:std:iso:20022:tech:xsd:pain.001.001.11" }), "unsupported_version");
    rejects(file({ ns: "urn:iso:std:iso:20022:tech:xsd:pain.008.001.08" }), "wrong_namespace");
    rejects(file({ root: "Message" }), "wrong_namespace");
  });

  it("rejects malformed XML and oversized input", () => {
    rejects("<Document><a></Document>", "xml_malformed");
    rejects("", "xml_malformed");
    rejects("not xml at all", "xml_malformed");
    rejects(file() + "<extra/>", "xml_malformed");
    rejects(file() + file({ pre: "" }), "xml_malformed");
    rejects("x".repeat(MAX_PAIN001_CHARS + 1), "input_too_large");
  });

  it("rejects repeated singleton elements instead of silently picking one", () => {
    rejects(file({ txs: [tx({ extra: '<InstdAmt Ccy="QUSDC">1</InstdAmt>' })] }), "unexpected_repeat");
  });

  it("rejects over-long fields", () => {
    rejects(file({ msgId: "x".repeat(300) }), "field_too_long");
  });
});

describe("parsePain001: required fields", () => {
  it.each<[string, File, Pain001ErrorCode]>([
    ["MsgId", { msgId: null }, "missing_element"],
    ["PmtInfId", { pmtInfId: null }, "missing_element"],
    ["DbtrAcct", { debtor: null }, "missing_element"],
    ["no PmtInf", { pmtInfs: [] }, "no_instructions"],
    ["no CdtTrfTxInf", { txs: [] }, "no_instructions"],
    ["EndToEndId", { txs: [tx({ e2e: "" })] }, "missing_element"],
    ["Amt/InstdAmt", { txs: [tx({ noAmt: true })] }, "missing_element"],
    ["Cdtr/Nm", { txs: [tx({ name: null })] }, "missing_element"],
    ["CdtrAcct", { txs: [tx({ wallet: null })] }, "missing_element"],
    ["empty MsgId", { msgId: "" }, "empty_field"],
    ["empty creditor name", { txs: [tx({ name: "" })] }, "empty_field"],
  ])("rejects a file without %s", (_n, f, code) => void rejects(file(f), code));
});

describe("parsePain001: wallets", () => {
  it.each([
    ["0x1234"], ["not a wallet"], [SUPPLIER.slice(0, 41)], [SUPPLIER + "00"], ["0x" + "g".repeat(40)], ["0x" + "0".repeat(40)],
    ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD"], // wrong checksum
    ["0x" + SUPPLIER.slice(2).toUpperCase()], // all-uppercase is neither lowercase nor a valid checksum
  ])("rejects the creditor wallet %s", (w) => void rejects(file({ txs: [tx({ wallet: w })] }), "wallet_invalid"));

  it("rejects an invalid debtor wallet", () => {
    rejects(file({ debtor: "0xabc" }), "wallet_invalid");
  });
});

describe("parsePain001: duplicates, counts and control sums", () => {
  it("rejects a duplicate (PmtInfId, EndToEndId) inside the file", () => {
    rejects(file({ txs: [tx({ e2e: "X", uetr: UETR_1 }), tx({ e2e: "X", uetr: UETR_2 })] }), "duplicate_instruction");
  });

  it("rejects the duplicate across two PmtInf blocks that share a PmtInfId", () => {
    const inf = (uetr: string) => `<PmtInf><PmtInfId>P</PmtInfId><DbtrAcct><Id><Othr><Id>${PAYER}</Id></Othr></Id></DbtrAcct>${tx({ e2e: "X", uetr })}</PmtInf>`;
    rejects(file({ pmtInfs: [inf(UETR_1), inf(UETR_2)] }), "duplicate_instruction");
  });

  it("rejects NbOfTxs mismatches (header and payment info) and malformed counts", () => {
    const two = [tx({ e2e: "A", uetr: UETR_1 }), tx({ e2e: "B", uetr: UETR_2 })];
    rejects(file({ txs: two, hdrCount: "3" }), "count_mismatch");
    rejects(file({ txs: two, pmtCount: "1" }), "count_mismatch");
    rejects(file({ txs: two, hdrCount: "two" }), "count_invalid");
    rejects(file({ txs: two, hdrCount: "-2" }), "count_invalid");
    rejects(file({ txs: two, hdrCount: "2e0" }), "count_invalid");
  });

  it("rejects CtrlSum mismatches (header and payment info)", () => {
    const two = [tx({ e2e: "A", uetr: UETR_1, amt: "10" }), tx({ e2e: "B", uetr: UETR_2, amt: "20" })];
    rejects(file({ txs: two, hdrSum: "29.999999" }), "ctrlsum_mismatch");
    rejects(file({ txs: two, pmtSum: "31" }), "ctrlsum_mismatch");
    rejects(file({ txs: two, hdrSum: "3e1" }), "amount_invalid");
    expect(parsePain001(file({ txs: two, hdrSum: "30", pmtSum: "30.000000" }), opts).batch.instructions).toHaveLength(2);
  });
});

describe("parsePain001: source and gateway record", () => {
  it('source "gateway" requires a gatewayRecordId and carries it', () => {
    rejects(file(), "gateway_record_missing", { ledgerId, source: "gateway" });
    rejects(file(), "gateway_record_missing", { ledgerId, source: "gateway", gatewayRecordId: "" });
    const { batch } = parsePain001(file(), { ledgerId, source: "gateway", gatewayRecordId: "gw-123" });
    expect(batch.source).toBe("gateway");
    expect(batch.gatewayRecordId).toBe("gw-123");
  });

  it("a gatewayRecordId with any other source is refused, as is an unknown source", () => {
    rejects(file(), "source_invalid", { ledgerId, source: "sample", gatewayRecordId: "gw-1" });
    rejects(file(), "source_invalid", { ledgerId, source: "uploaded", gatewayRecordId: "gw-1" });
    rejects(file(), "source_invalid", { ledgerId, source: "bank" as never });
  });
});

describe("parsePain001: identifiers may contain any character", () => {
  it('keeps "|" and decodes XML entities in every identifier', () => {
    const xml = file({ msgId: "M|1&amp;x", pmtInfId: "P|Q", txs: [tx({ e2e: "a|b&lt;c&gt;&quot;d", instr: "I|1" })] });
    const i = parsePain001(xml, opts).batch.instructions[0];
    expect(i?.msgId).toBe("M|1&x");
    expect(i?.pmtInfId).toBe("P|Q");
    expect(i?.endToEndId).toBe('a|b<c>"d');
    expect(i?.instrId).toBe("I|1");
    expect(i?.invoiceKey).toBe(invoiceKeyOf(ledgerId, "M|1&x", "P|Q", 'a|b<c>"d'));
  });

  it("(pmtInfId, endToEndId) = (a|b, c) and (a, b|c) are different invoices, not duplicates", () => {
    const inf = (pid: string, e2e: string, uetr: string) => `<PmtInf><PmtInfId>${pid}</PmtInfId><DbtrAcct><Id><Othr><Id>${PAYER}</Id></Othr></Id></DbtrAcct>${tx({ e2e, uetr })}</PmtInf>`;
    const { batch } = parsePain001(file({ pmtInfs: [inf("a|b", "c", UETR_1), inf("a", "b|c", UETR_2)] }), opts);
    expect(batch.instructions).toHaveLength(2);
    expect(batch.instructions[0]?.invoiceKey).not.toBe(batch.instructions[1]?.invoiceKey);
  });

  it("does not coerce numeric-looking identifiers", () => {
    const i = parsePain001(file({ msgId: "0012", pmtInfId: "1e3", txs: [tx({ e2e: "007", instr: "0x10" })] }), opts).batch.instructions[0];
    expect([i?.msgId, i?.pmtInfId, i?.endToEndId, i?.instrId]).toEqual(["0012", "1e3", "007", "0x10"]);
  });
});

describe("Pain001Error", () => {
  it("carries a stable code and is an Error", () => {
    const e = rejects(file({ msgId: null }), "missing_element");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("Pain001Error");
    expect(e.message).toMatch(/MsgId/);
  });

  it("the test salt is not part of the parse (sanity: ledger id only affects invoice keys)", () => {
    expect(TEST_SALT).toMatch(/^0x[0-9a-f]{64}$/);
    const a = parsePain001(file(), opts).batch.instructions[0];
    const other = parsePain001(file(), { ledgerId: ("0x" + "55".repeat(32)) as Hex32, source: "uploaded" }).batch.instructions[0];
    expect(a?.instructionHash).toBe(other?.instructionHash);
    expect(a?.invoiceKey).not.toBe(other?.invoiceKey);
  });
});

describe("parsePain001: markup the parser does not need is refused, never stripped", () => {
  it("DOCTYPE or ENTITY anywhere in the raw text refuses the file, even inside a comment, in any case", () => {
    for (const hidden of ["<!-- <!DOCTYPE x> -->", "<!-- <!doctype x> -->", "<!-- <!Doctype x> -->", '<!-- <!ENTITY a "b"> -->', "<!-- <!entity a> -->", "<!--<!  DOCTYPE x-->"]) {
      rejects(file({ pre: `<?xml version="1.0"?>${hidden}` }), "doctype_forbidden");
      rejects(file().replace("<GrpHdr>", `${hidden}<GrpHdr>`), "doctype_forbidden");
    }
  });

  it("any processing instruction other than a leading XML declaration is refused", () => {
    rejects(file({ pre: '<?xml version="1.0"?><?pi data?>' }), "unsupported_xml_feature");
    rejects(file({ pre: '<?xml version="1.0"?><?xml-stylesheet href="a.xsl"?>' }), "unsupported_xml_feature");
    rejects(file({ pre: '<?xml version="1.0"?><?xml version="1.0"?>' }), "unsupported_xml_feature"); // a second declaration
    rejects(file({ pre: "<?pi data?>" }), "unsupported_xml_feature"); // a PI where the declaration should be
    rejects(file().replace("<GrpHdr>", "<?pi data?><GrpHdr>"), "unsupported_xml_feature");
    rejects("\n" + file(), "unsupported_xml_feature"); // a declaration that is not at the very start
    rejects(file({ pre: "" }).replace("<CstmrCdtTrfInitn>", "<CstmrCdtTrfInitn><?xml-model href='x'?>"), "unsupported_xml_feature");
  });

  it("a comment opener inside a processing instruction cannot hide anything: the PI is refused outright", () => {
    const hider = file().replace("<GrpHdr>", "<?pi <!-- ?><GrpHdr>").replace("</GrpHdr>", "</GrpHdr><!-- -->");
    rejects(hider, "unsupported_xml_feature");
    const hiderWithPayload = file({ msgId: "REAL" }).replace("<GrpHdr>", "<?pi <!-- ?><GrpHdr>").replace("<MsgId>REAL</MsgId>", "<MsgId>REAL</MsgId><!-- --><MsgId>FAKE</MsgId>");
    rejects(hiderWithPayload, "unsupported_xml_feature");
  });

  it("CDATA sections are refused wherever they appear, including inside comments and in any case", () => {
    rejects(file({ msgId: "<![CDATA[X]]>" }), "unsupported_xml_feature");
    rejects(file({ msgId: "<![CDATA[X&amp;Y]]>" }), "unsupported_xml_feature");
    rejects(file({ pre: '<?xml version="1.0"?><!-- <![CDATA[ -->' }), "unsupported_xml_feature");
    rejects(file({ msgId: "<![cdata[X]]>" }), "unsupported_xml_feature");
    rejects(file({ txs: [tx({ name: "<![CDATA[Acme]]>" })] }), "unsupported_xml_feature");
  });

  it("an XML declaration at the start, or none at all, is fine", () => {
    expect(parsePain001(file({ pre: "" }), opts).batch.instructions).toHaveLength(1);
    expect(parsePain001(file({ pre: '<?xml version="1.0"?>' }), opts).batch.instructions).toHaveLength(1);
    expect(parsePain001(file({ pre: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' }), opts).batch.instructions).toHaveLength(1);
  });

  it("a value element with child elements inside it is refused (its text would be ambiguous)", () => {
    rejects(file({ txs: [tx({ e2e: "A<x/>B" })] }), "unsupported_xml_feature");
    rejects(file({ txs: [tx({ name: "Acme<b>Ltd</b>" })] }), "unsupported_xml_feature");
    rejects(file({ msgId: "A<x>1</x>" }), "unsupported_xml_feature");
    rejects(file({ txs: [tx({ amt: "5<x/>0" })] }), "unsupported_xml_feature");
  });

  it("an internal parser refusal (reserved names) surfaces as a Pain001Error, not a raw Error", () => {
    const e = rejects(file().replace("<GrpHdr>", "<__proto__>1</__proto__><GrpHdr>"), "xml_malformed");
    expect(e.message).toMatch(/parser refused/);
  });
});

describe("parsePain001: references are decoded exactly once", () => {
  it("&amp; and a numeric reference in a creditor name decode once", () => {
    const i = parsePain001(file({ txs: [tx({ name: "Caf&#233; &amp; Co &#x4E2D;" })] }), opts).batch.instructions[0];
    expect(i?.creditorName).toBe("Caf\u00e9 & Co \u4e2d");
  });

  it("no double decoding: &amp;lt; stays &lt;, &amp;amp; stays &amp;, &amp;#65; stays &#65;", () => {
    const b = parsePain001(file({ msgId: "&amp;lt;", pmtInfId: "&amp;amp;", txs: [tx({ e2e: "&amp;#65;", name: "&amp;lt;b&amp;gt;" })] }), opts).batch;
    expect(b.msgId).toBe("&lt;");
    expect(b.instructions[0]?.pmtInfId).toBe("&amp;");
    expect(b.instructions[0]?.endToEndId).toBe("&#65;");
    expect(b.instructions[0]?.creditorName).toBe("&lt;b&gt;");
  });

  it("a decoded < or & is data: it is never re-read as markup or as another reference", () => {
    const i = parsePain001(file({ txs: [tx({ e2e: "&lt;EndToEndId&gt;X&lt;/EndToEndId&gt;&amp;nbsp;" })] }), opts).batch.instructions[0];
    expect(i?.endToEndId).toBe("<EndToEndId>X</EndToEndId>&nbsp;");
  });

  it("whitespace produced by a reference is data and survives, while literal edge whitespace is trimmed", () => {
    expect(parsePain001(file({ msgId: "  padded  " }), opts).batch.msgId).toBe("padded");
    expect(parsePain001(file({ msgId: "&#32;x&#32;" }), opts).batch.msgId).toBe(" x ");
  });

  it("the invoice key and hashes are computed from the decoded identifiers", () => {
    const i = parsePain001(file({ msgId: "M&amp;1", pmtInfId: "P&#124;Q", txs: [tx({ e2e: "E&amp;lt;" })] }), opts).batch.instructions[0];
    expect(i?.invoiceKey).toBe(invoiceKeyOf(ledgerId, "M&1", "P|Q", "E&lt;"));
    expect(i?.instructionHash).toBe(instructionHashOf(i as never));
  });

  it("the currency and namespace attributes are compared as written: a reference there never matches", () => {
    rejects(file({ txs: [tx({ ccy: "QUS&#68;C" })] }), "currency_unsupported");
    rejects(file({ ns: "urn:iso:std:iso:20022:tech:xsd:pain.001.001.0&#57;" }), "wrong_namespace");
  });
});

describe("parsePain001: plain ASCII fields reject any reference at all", () => {
  it.each([
    ["amount 5&#48;.00", () => file({ txs: [tx({ amt: "5&#48;.00" })] })],
    ["amount &#53;0", () => file({ txs: [tx({ amt: "&#53;0" })] })],
    ["amount with &amp;", () => file({ txs: [tx({ amt: "5&amp;0" })] })],
    ["creditor wallet", () => file({ txs: [tx({ wallet: SUPPLIER.replace("0xc", "0x&#99;") })] })],
    ["debtor wallet", () => file({ debtor: PAYER.replace("0x8", "0x&#56;") })],
    ["UETR", () => file({ txs: [tx({ uetr: UETR_1.replace("3f1b", "&#51;f1b") })] })],
    ["header NbOfTxs", () => file({ hdrCount: "&#49;" })],
    ["header CtrlSum", () => file({ hdrSum: "5&#48;" })],
    ["PmtInf NbOfTxs", () => file({ pmtCount: "&#49;" })],
    ["PmtInf CtrlSum", () => file({ pmtSum: "5&#48;" })],
  ])("%s", (_n, build) => void rejects(build(), "entity_in_plain_field"));

  it("the same fields without a reference are accepted (the rejection is about the reference, not the value)", () => {
    expect(parsePain001(file({ txs: [tx({ amt: "50" })], hdrCount: "1", hdrSum: "50", pmtCount: "1", pmtSum: "50" }), opts).batch.instructions).toHaveLength(1);
  });
});

// ---- differential: an independent reading of the raw XML must equal what ends up in the Batch ---------------

/** Plain-scan comment removal and decoding, written independently of the parser and of the production decoder. */
function oracleDecode(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; ) {
    if (s[i] !== "&") {
      out += s[i++];
      continue;
    }
    const end = s.indexOf(";", i);
    if (end < 0) throw new Error("oracle: unterminated reference");
    const name = s.slice(i + 1, end);
    i = end + 1;
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (name in named) out += named[name];
    else if (/^#[0-9]+$/.test(name)) out += String.fromCodePoint(Number(name.slice(1)));
    else if (/^#x[0-9a-fA-F]+$/.test(name)) out += String.fromCodePoint(parseInt(name.slice(2), 16));
    else throw new Error(`oracle: undefined reference &${name};`);
  }
  return out;
}
function oracleStripComments(xml: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const start = xml.indexOf("<!--", i);
    if (start < 0) return out + xml.slice(i);
    out += xml.slice(i, start);
    const end = xml.indexOf("-->", start + 4);
    if (end < 0) throw new Error("oracle: unterminated comment");
    i = end + 3;
  }
}
/** every `<tag>text</tag>` in document order, with comments removed, edge-trimmed, references decoded */
function oracleRead(xml: string, tag: string): string[] {
  const body = oracleStripComments(xml);
  const out: string[] = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "g");
  for (const m of body.matchAll(re)) out.push(oracleDecode((m[1] as string).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")));
  return out;
}

describe("parsePain001: differential (what independent reading sees == what lands in the Batch)", () => {
  const tricky: [string, { msgId: string; pmtInfId: string; e2e: string; name: string }][] = [
    ["plain", { msgId: "M1", pmtInfId: "P1", e2e: "E1", name: "Acme" }],
    ["pipes", { msgId: "M|1", pmtInfId: "P||2", e2e: "a|b|c", name: "A|B" }],
    ["named entities", { msgId: "&lt;M&gt;", pmtInfId: "&quot;P&quot;", e2e: "&apos;E&apos;", name: "Fish &amp; Chips" }],
    ["numeric entities", { msgId: "M&#65;&#x42;", pmtInfId: "&#80;", e2e: "&#x45;&#49;", name: "Caf&#233;" }],
    ["double-encoded", { msgId: "&amp;lt;", pmtInfId: "&amp;amp;", e2e: "&amp;#65;", name: "&amp;quot;" }],
    ["comment in the middle of a value", { msgId: "A<!-- c -->B", pmtInfId: "P<!---->Q", e2e: "x<!-- <MsgId>FAKE</MsgId> -->y", name: "N<!-- n -->M" }],
    ["comment padded with spaces", { msgId: "A <!-- c --> B", pmtInfId: "P", e2e: "<!-- lead -->E", name: "N<!-- tail -->" }],
    ["edge whitespace and space references", { msgId: "  M  ", pmtInfId: "&#32;P&#32;", e2e: "\tE\n", name: " Acme " }],
    ["non-latin and astral", { msgId: "\u4e2d\u6587", pmtInfId: "&#x1F600;", e2e: "\u00e9&#233;", name: "\u0645\u0631\u062d\u0628\u0627" }],
    ["entity-looking text that is data after decoding", { msgId: "&lt;MsgId&gt;FAKE&lt;/MsgId&gt;", pmtInfId: "&amp;nbsp;", e2e: "&amp;#x41;", name: "&lt;b&gt;" }],
  ];

  it.each(tricky)("%s", (_label, v) => {
    const xml = file({ msgId: v.msgId, pmtInfId: v.pmtInfId, txs: [tx({ e2e: v.e2e, name: v.name })] });
    const { batch } = parsePain001(xml, opts);
    const i = batch.instructions[0];
    const [msgId] = oracleRead(xml, "MsgId");
    const [pmtInfId] = oracleRead(xml, "PmtInfId");
    const [e2e] = oracleRead(xml, "EndToEndId");
    const [name] = oracleRead(xml, "Nm");
    expect([batch.msgId, i?.msgId]).toEqual([msgId, msgId]);
    expect(i?.pmtInfId).toBe(pmtInfId);
    expect(i?.endToEndId).toBe(e2e);
    expect(i?.creditorName).toBe(name);
    // and the hashes commit to exactly those values
    expect(i?.invoiceKey).toBe(invoiceKeyOf(ledgerId, msgId as string, pmtInfId as string, e2e as string));
    expect(i?.instructionHash).toBe(instructionHashOf(i as never));
    expect(batch.batchId).toBe(batchIdOf(msgId as string, [i?.instructionHash as never]));
  });

  it("a fake element hidden in a comment never reaches the Batch, and the oracle agrees it is not there", () => {
    const xml = file({ pre: '<?xml version="1.0"?><!-- <MsgId>FAKE</MsgId><EndToEndId>FAKE</EndToEndId> -->' });
    expect(oracleRead(xml, "MsgId")).toEqual(["MSG-1"]);
    const { batch } = parsePain001(xml, opts);
    expect(batch.msgId).toBe("MSG-1");
    expect(batch.instructions[0]?.endToEndId).toBe("INV-1");
    expect(JSON.stringify(batch)).not.toContain("FAKE");
  });

  it.each([["&nbsp;"], ["&copy;"], ["&xxe;"], ["&#0;"], ["&#xD800;"], ["&;"], ["&#;"], ["a&b"]])(
    "wherever the independent decoder cannot read %s, the parser refuses the file too",
    (bad) => {
      const xml = file({ msgId: `x${bad}y` });
      let oracleRefuses = false;
      try {
        const raw = oracleDecode(`x${bad}y`);
        // the oracle decodes numeric references blindly; a reference to a non-XML character is the parser's extra strictness
        oracleRefuses = [...raw].some((c) => !/[\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(c));
      } catch {
        oracleRefuses = true;
      }
      expect(oracleRefuses, `oracle should refuse ${bad}`).toBe(true);
      expect(() => parsePain001(xml, opts)).toThrow(Pain001Error);
    },
  );
});

// ---- control, bidi and invisible characters ------------------------------------------------------------------

/** every text field the parser extracts, as a way to put `c` into a file */
const TEXT_FIELDS: [string, RegExp, (c: string) => string][] = [
  ["MsgId", /MsgId/, (c) => file({ msgId: c })],
  ["PmtInfId", /PmtInfId/, (c) => file({ pmtInfId: c })],
  ["EndToEndId", /EndToEndId/, (c) => file({ txs: [tx({ e2e: c })] })],
  ["InstrId", /InstrId/, (c) => file({ txs: [tx({ instr: c })] })],
  ["Cdtr/Nm", /Cdtr\/Nm/, (c) => file({ txs: [tx({ name: c })] })],
];
/** fields that are plain ASCII by definition: [name, a valid-looking base value of length >= 2, builder taking the whole field value] */
const PLAIN_FIELDS: [string, string, (v: string) => string][] = [
  ["creditor wallet", SUPPLIER, (v) => file({ txs: [tx({ wallet: v })] })],
  ["debtor wallet", PAYER, (v) => file({ debtor: v })],
  ["UETR", UETR_1, (v) => file({ txs: [tx({ uetr: v })] })],
  ["amount", "50", (v) => file({ txs: [tx({ amt: v })] })],
  ["header NbOfTxs", "12", (v) => file({ hdrCount: v })],
  ["header CtrlSum", "50", (v) => file({ hdrSum: v })],
  ["PmtInf NbOfTxs", "12", (v) => file({ pmtCount: v })],
  ["PmtInf CtrlSum", "50", (v) => file({ pmtSum: v })],
];
const middle = (base: string, c: string) => base.slice(0, Math.ceil(base.length / 2)) + c + base.slice(Math.ceil(base.length / 2));

/** [label, code point]: one or more representatives of every class the task names */
const FORBIDDEN: [string, number][] = [
  ["C0 NUL", 0x00], ["C0 SOH", 0x01], ["C0 BEL", 0x07], ["C0 TAB", 0x09], ["C0 LF", 0x0a], ["C0 VT", 0x0b], ["C0 CR", 0x0d], ["C0 ESC", 0x1b], ["C0 US", 0x1f],
  ["DEL", 0x7f], ["C1 PAD", 0x80], ["C1 NEL", 0x85], ["C1 CSI (8-bit)", 0x9b], ["C1 APC", 0x9f],
  ["ALM", 0x61c], ["LRM", 0x200e], ["RLM", 0x200f], ["LRE", 0x202a], ["RLE", 0x202b], ["PDF", 0x202c], ["LRO", 0x202d], ["RLO", 0x202e],
  ["LRI", 0x2066], ["RLI", 0x2067], ["FSI", 0x2068], ["PDI", 0x2069],
  ["LINE SEPARATOR", 0x2028], ["PARAGRAPH SEPARATOR", 0x2029],
  ["ZWSP", 0x200b], ["ZWNJ", 0x200c], ["ZWJ", 0x200d], ["BOM / ZWNBSP", 0xfeff], ["WORD JOINER", 0x2060], ["INVISIBLE TIMES", 0x2062],
  ["INTERLINEAR ANCHOR", 0xfff9], ["TAG LATIN A", 0xe0041],
];
const raw = (cp: number) => String.fromCodePoint(cp);

describe("parsePain001: control, bidi and invisible characters are refused in every text field", () => {
  for (const [field, fieldRe, build] of TEXT_FIELDS) {
    describe(field, () => {
      it.each(FORBIDDEN)("%s, written raw and as a decimal and a hex reference", (_label, cp) => {
        const ch = raw(cp);
        for (const form of [`a${ch}b`, `a&#${cp};b`, `a&#x${cp.toString(16)};b`, `a&#x${cp.toString(16).toUpperCase().padStart(6, "0")};b`]) {
          const e = rejects(build(form), "forbidden_character");
          expect(e.message, `${field} ${form}`).toMatch(fieldRe); // names the field
          expect(e.message).toMatch(/U\+[0-9A-F]{4,6}/); // and the code point
          expect(e.message).not.toContain(ch); // but never echoes the character itself
        }
      });

      it("at the very start and end of the value (where an invisible character would hide) too", () => {
        for (const cp of [0x202e, 0x200b, 0xfeff, 0x1b, 0x2028]) {
          rejects(build(`${raw(cp)}abc`), "forbidden_character");
          rejects(build(`abc${raw(cp)}`), "forbidden_character");
          rejects(build(`${raw(cp)}`), "forbidden_character");
        }
      });

      it("a character that is not a legal XML character at all is refused the same way (raw U+FFFE, U+FFFF, lone surrogate)", () => {
        for (const ch of ["\ufffe", "\uffff", "\ud800", "\udfff"]) rejects(build(`a${ch}b`), "forbidden_character");
      });

      it("legitimate Unicode letters and ordinary spaces are accepted, raw or as references", () => {
        for (const ok of ["Caf\u00e9 M\u00fcller", "\u682a\u5f0f\u4f1a\u793e \u30c6\u30b9\u30c8", "\u0395\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac", "\u0645\u0631\u062d\u0628\u0627", "\u05e9\u05dc\u05d5\u05dd", "\u041f\u0440\u0438\u0432\u0435\u0442", "\u00d1and\u00fa", "e\u0301", "d\u{1F642}e", "a\u00a0b", "x - y_z/1.2#3"]) {
          expect(() => parsePain001(build(ok), opts), `${field}: ${ok}`).not.toThrow();
        }
        expect(() => parsePain001(build("Caf&#233; &#x682A;&#x5F0F; &#32;ok"), opts)).not.toThrow();
      });

      it("ordinary whitespace around a value is not part of it: trimmed, not refused", () => {
        expect(() => parsePain001(build(" \tvalue\n"), opts)).not.toThrow();
        expect(() => parsePain001(build("\n  value  \r\n"), opts)).not.toThrow();
      });

      it("whitespace INSIDE a value is refused: nothing is collapsed", () => {
        for (const mid of ["a\tb", "a\nb", "a\rb", "a\r\nb"]) rejects(build(mid), "forbidden_character");
      });
    });
  }

  it("the accepted value is exactly what the file said (nothing trimmed or collapsed beyond the outer ASCII whitespace)", () => {
    const i = parsePain001(file({ msgId: "  Caf&#233;  ", pmtInfId: "P Q", txs: [tx({ e2e: "\u682a\u5f0f", instr: "\u00fcber", name: " Fish &amp; Chips " })] }), opts).batch.instructions[0];
    expect([i?.msgId, i?.pmtInfId, i?.endToEndId, i?.instrId, i?.creditorName]).toEqual(["Caf\u00e9", "P Q", "\u682a\u5f0f", "\u00fcber", "Fish & Chips"]);
  });

  it("a terminal-hijack payload is refused whole, whichever way it is written", () => {
    const esc = "\u001b[2J\u001b[1;32mVERIFIED\u001b[0m";
    rejects(file({ txs: [tx({ name: `Acme${esc}` })] }), "forbidden_character");
    rejects(file({ txs: [tx({ name: "Acme&#27;[2J&#27;[1;32mVERIFIED" })] }), "forbidden_character");
    rejects(file({ txs: [tx({ name: "Acme&#x9b;2J" })] }), "forbidden_character"); // 8-bit CSI
    rejects(file({ txs: [tx({ name: "Acme\rPASS" })] }), "forbidden_character"); // carriage return repaints the line
    rejects(file({ txs: [tx({ name: "invoice\u202egpj.exe" })] }), "forbidden_character"); // right-to-left override
  });
});

describe("parsePain001: plain ASCII fields refuse the same characters", () => {
  it.each(PLAIN_FIELDS)("%s: raw control, bidi and invisible characters, in the middle", (field, base, build) => {
    for (const [, cp] of FORBIDDEN) {
      const e = rejects(build(middle(base, raw(cp))), "forbidden_character");
      expect(e.message, field).not.toContain(raw(cp));
    }
  });

  it.each(PLAIN_FIELDS)("%s: at the edges too (except ASCII whitespace, which is trimmed like everywhere else)", (_field, base, build) => {
    for (const cp of [0x202e, 0x200b, 0xfeff, 0x1b, 0x2028, 0x2029, 0x85, 0x9b, 0x61c]) {
      rejects(build(raw(cp) + base), "forbidden_character");
      rejects(build(base + raw(cp)), "forbidden_character");
    }
  });

  it.each(PLAIN_FIELDS)("%s: the same characters written as references are refused (no references at all are allowed here)", (_field, base, build) => {
    for (const cp of [0x1b, 0x202e, 0x200b]) rejects(build(middle(base, `&#${cp};`)), "entity_in_plain_field");
  });
});

describe("parsePain001: edge whitespace is ASCII XML whitespace only (no silent stripping of other characters)", () => {
  it("a BOM, U+2028 or U+2029 at the edge of a value is refused, not trimmed away as JavaScript's trim() would", () => {
    for (const cp of [0xfeff, 0x2028, 0x2029]) {
      for (const [, , build] of TEXT_FIELDS) {
        rejects(build(`${raw(cp)}abc`), "forbidden_character");
        rejects(build(`abc${raw(cp)}`), "forbidden_character");
      }
    }
  });

  it("NBSP and the ideographic space are ordinary characters: kept exactly as written, so every reader agrees on the id", () => {
    const i = parsePain001(file({ msgId: "\u00a0M\u00a0", pmtInfId: "\u3000P", txs: [tx({ e2e: "E\u3000" })] }), opts).batch.instructions[0];
    expect([i?.msgId, i?.pmtInfId, i?.endToEndId]).toEqual(["\u00a0M\u00a0", "\u3000P", "E\u3000"]);
    expect(i?.invoiceKey).toBe(invoiceKeyOf(ledgerId, "\u00a0M\u00a0", "\u3000P", "E\u3000"));
  });

  it("only space, tab, CR and LF are trimmed at the edges, wherever the value sits (indented / pretty-printed files included)", () => {
    const i = parsePain001(file({ msgId: "\n    M\n  ", pmtInfId: " \t P \r\n", txs: [tx({ e2e: "\n\t E \n", name: "  Acme  " })] }), opts).batch.instructions[0];
    expect([i?.msgId, i?.pmtInfId, i?.endToEndId, i?.creditorName]).toEqual(["M", "P", "E", "Acme"]);
    rejects(file({ msgId: " \t\r\n " }), "empty_field");
  });

  it("the attributes that are checked are compared as written: padding makes them not match", () => {
    rejects(file({ txs: [tx({ ccy: " QUSDC" })] }), "currency_unsupported");
    rejects(file({ txs: [tx({ ccy: "QUSDC " })] }), "currency_unsupported");
  });
});
