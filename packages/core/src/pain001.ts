import { XMLParser, XMLValidator } from "fast-xml-parser";
import { isAddress } from "viem";
import { canonicalJson } from "./canonical.js";
import { CHAIN_ID, PAIN001_VERSION, QUSDC_DECIMALS } from "./constants.js";
import { instructionHashOf, invoiceKeyOf, keccakUtf8 } from "./hash.js";
import { deriveUetr, uuidToHex16 } from "./reference.js";
import type { Address, Batch, Hex32, Instruction, InstructionSource } from "./types.js";

/**
 * pain.001.001.09 parser: ISO 20022 CustomerCreditTransferInitiation, the subset RemitWeft reconciles.
 *
 * IMPORTANT LIMITATION. This is STRUCTURAL validation only: required elements are present, amounts and
 * wallets are well-formed, control totals add up and identifiers are unique. It does NOT validate against
 * the official XSD (the same limitation as the QIE gateway's `schemaPack: "structural"`). A file this
 * parser accepts is not thereby a schema-valid pain.001, and nothing here means the QIE gateway processed it.
 */

export const PAIN001_NAMESPACE = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.09";

/** Hard cap on input size (characters). Instruction files for a treasury run are a few KB. */
export const MAX_PAIN001_CHARS = 5_000_000;
/** Largest accepted instruction amount in base units (10^30): far below uint256, far above any real payment. */
export const MAX_AMOUNT_BASE_UNITS = 10n ** 30n;
/** Sanity cap for any single text field. ISO limits are shorter (35/140); we only guard against abuse. */
const MAX_FIELD_CHARS = 256;

export type Pain001ErrorCode =
  | "input_too_large"
  | "xml_malformed"
  | "doctype_forbidden"
  | "wrong_namespace"
  | "unsupported_version"
  | "missing_element"
  | "unexpected_repeat"
  | "empty_field"
  | "field_too_long"
  | "no_instructions"
  | "amount_invalid"
  | "amount_precision"
  | "amount_zero"
  | "amount_out_of_range"
  | "currency_unsupported"
  | "wallet_invalid"
  | "uetr_invalid"
  | "duplicate_instruction"
  | "duplicate_uetr"
  | "count_mismatch"
  | "ctrlsum_mismatch"
  | "count_invalid"
  | "source_invalid"
  | "gateway_record_missing";

export class Pain001Error extends Error {
  readonly code: Pain001ErrorCode;
  constructor(code: Pain001ErrorCode, message: string) {
    super(message);
    this.name = "Pain001Error";
    this.code = code;
  }
}

export interface ParsePain001Options {
  ledgerId: Hex32;
  source: InstructionSource;
  /** required when (and only when) source === "gateway": the gateway-side record this file came from */
  gatewayRecordId?: string;
}

const fail = (code: Pain001ErrorCode, message: string): never => {
  throw new Pain001Error(code, message);
};

/**
 * batchId = keccak256(canonicalJson({ instructionHashes: sorted, msgId })).
 * Order-independent: the same set of instructions under one MsgId always gets the same id.
 */
export function batchIdOf(msgId: string, instructionHashes: readonly Hex32[]): Hex32 {
  return keccakUtf8(canonicalJson({ instructionHashes: [...instructionHashes].map((h) => h.toLowerCase()).sort(), msgId }));
}

/**
 * Decimal string -> integer base units with string math only (no floats, no exponents).
 * Accepts `123`, `123.4`, `123.456789` (at most `decimals` fraction digits); rejects everything else.
 * Exported for the testkit and other lanes; throws Pain001Error.
 */
export function parseDecimalAmount(raw: string, opts: { allowZero?: boolean; what?: string } = {}): bigint {
  const what = opts.what ?? "amount";
  const m = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!m) return fail("amount_invalid", `${what} "${clip(raw)}" is not a plain non-negative decimal number`);
  const intPart = m[1] as string;
  const frac = m[2] ?? "";
  if (frac.length > QUSDC_DECIMALS) {
    return fail("amount_precision", `${what} "${clip(raw)}" has more than ${QUSDC_DECIMALS} fraction digits`);
  }
  if (intPart.length > 40) return fail("amount_out_of_range", `${what} "${clip(raw)}" is out of range`);
  const units = BigInt(intPart + frac.padEnd(QUSDC_DECIMALS, "0"));
  if (units === 0n && !opts.allowZero) return fail("amount_zero", `${what} must be greater than zero`);
  if (units > MAX_AMOUNT_BASE_UNITS) return fail("amount_out_of_range", `${what} "${clip(raw)}" is out of range`);
  return units;
}

const clip = (s: string) => (s.length > 40 ? s.slice(0, 40) + "…" : s);

/** XML 1.0 `Char` production: the only code points a character reference may name. */
const isXmlChar = (cp: number) =>
  cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);

/**
 * Only the five predefined entities and valid numeric character references may appear. Anything else (an undefined
 * `&xxe;`, a bare `&`, an HTML-only name like `&copy;`, `&#0;`) is refused, so the identifiers we hash are exactly
 * what any other XML reader sees. fast-xml-parser is lenient about all of these, hence the explicit scan.
 */
function checkReferences(text: string): void {
  if (text.includes("<![CDATA[")) return fail("xml_malformed", "CDATA sections are not supported");
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, "");
  for (const m of withoutComments.matchAll(/&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9A-Fa-f]{1,6}));|&/g)) {
    if (m[0] === "&") return fail("xml_malformed", "undefined or malformed entity reference (only &amp; &lt; &gt; &quot; &apos; and numeric references are allowed)");
    const cp = m[2] !== undefined ? Number.parseInt(m[2], 10) : m[3] !== undefined ? Number.parseInt(m[3], 16) : null;
    if (cp !== null && !isXmlChar(cp)) return fail("xml_malformed", `character reference to U+${cp.toString(16).toUpperCase()} is not a legal XML character`);
  }
}

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/** Walks the parsed tree. All lookups honour the root's namespace prefix (if any). */
class Reader {
  constructor(private readonly prefix: string) {}

  private key(name: string) {
    return this.prefix + name;
  }

  /** Optional single child element; arrays (repeats) are an error. */
  opt(node: Node, name: string, where: string): unknown {
    const v = node[this.key(name)];
    if (Array.isArray(v)) return fail("unexpected_repeat", `${where}/${name} must appear at most once`);
    return v;
  }

  req(node: Node, name: string, where: string): unknown {
    const v = this.opt(node, name, where);
    if (v === undefined) return fail("missing_element", `${where}/${name} is required`);
    return v;
  }

  node(node: Node, name: string, where: string): Node {
    const v = this.req(node, name, where);
    if (v === "") return fail("missing_element", `${where}/${name} is empty`);
    if (!isNode(v)) return fail("missing_element", `${where}/${name} must contain child elements`);
    return v;
  }

  optNode(node: Node, name: string, where: string): Node | undefined {
    const v = this.opt(node, name, where);
    if (v === undefined) return undefined;
    if (!isNode(v)) return fail("missing_element", `${where}/${name} must contain child elements`);
    return v;
  }

  list(node: Node, name: string, where: string): Node[] {
    const v = node[this.key(name)];
    if (v === undefined) return [];
    const arr = Array.isArray(v) ? v : [v];
    return arr.map((x) => (isNode(x) ? x : fail("missing_element", `${where}/${name} must contain child elements`)));
  }

  /** Required, non-empty text. Leaf elements with attributes (e.g. Ccy) expose their text as `#text`. */
  text(node: Node, name: string, where: string): string {
    return this.textOf(this.req(node, name, where), `${where}/${name}`);
  }

  optText(node: Node, name: string, where: string): string | undefined {
    const v = this.opt(node, name, where);
    return v === undefined ? undefined : this.textOf(v, `${where}/${name}`);
  }

  textOf(v: unknown, where: string): string {
    const s = typeof v === "string" ? v : isNode(v) && typeof v["#text"] === "string" ? (v["#text"] as string) : null;
    if (s === null) return fail("empty_field", `${where} must be a text element`);
    if (s.length === 0) return fail("empty_field", `${where} is empty`);
    if (s.length > MAX_FIELD_CHARS) return fail("field_too_long", `${where} is longer than ${MAX_FIELD_CHARS} characters`);
    return s;
  }
}

function wallet(raw: string, where: string): Address {
  if (!isAddress(raw) || /^0x0{40}$/i.test(raw)) {
    return fail("wallet_invalid", `${where} "${clip(raw)}" is not a valid wallet address (0x + 40 hex, lowercase or correctly checksummed)`);
  }
  return raw.toLowerCase() as Address;
}

function nbOfTxs(raw: string, where: string): bigint {
  if (!/^\d{1,15}$/.test(raw)) return fail("count_invalid", `${where} must be 1-15 digits`);
  return BigInt(raw);
}

export function parsePain001(xml: string, opts: ParsePain001Options): { batch: Batch; warnings: string[] } {
  if (typeof xml !== "string") return fail("xml_malformed", "input must be a string");
  if (xml.length > MAX_PAIN001_CHARS) return fail("input_too_large", `input exceeds ${MAX_PAIN001_CHARS} characters`);
  if (opts.source !== "sample" && opts.source !== "uploaded" && opts.source !== "gateway") {
    return fail("source_invalid", `unknown instruction source "${String(opts.source)}"`);
  }
  if (opts.source === "gateway") {
    if (!opts.gatewayRecordId) return fail("gateway_record_missing", 'source "gateway" requires a gatewayRecordId');
  } else if (opts.gatewayRecordId !== undefined) {
    return fail("source_invalid", 'gatewayRecordId is only allowed with source "gateway"');
  }

  const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  // XXE / entity-expansion defence: a pain.001 never needs a DTD. Refuse outright, before any parsing.
  if (/<!\s*(DOCTYPE|ENTITY)/i.test(text)) {
    return fail("doctype_forbidden", "DOCTYPE and ENTITY declarations are not allowed");
  }
  checkReferences(text);
  const wellFormed = XMLValidator.validate(text);
  if (wellFormed !== true) {
    return fail("xml_malformed", `not well-formed XML: ${wellFormed.err.msg} (line ${wellFormed.err.line})`);
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false, // keep every value a string: no number coercion, leading zeros preserved
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    htmlEntities: true, // decodes numeric character references; checkReferences() has already limited what may appear
    isArray: (name) => /(^|:)(PmtInf|CdtTrfTxInf)$/.test(name),
  });
  const tree = parser.parse(text) as Node;

  // the validator tolerates trailing top-level elements; an XML document has exactly one root
  const roots = Object.keys(tree).filter((k) => !k.startsWith("?"));
  if (roots.length !== 1 || Array.isArray(tree[roots[0] as string])) return fail("xml_malformed", "a document must have exactly one root element");
  const rootKey = roots[0] as string;
  const m = /^(?:([A-Za-z_][\w.-]*):)?Document$/.exec(rootKey);
  if (!m) return fail("wrong_namespace", "root element must be <Document>");
  const prefix = m[1] ? m[1] + ":" : "";
  const root = tree[rootKey];
  if (!isNode(root)) return fail("missing_element", "<Document> is empty");
  const nsAttr = root[m[1] ? `@_xmlns:${m[1]}` : "@_xmlns"];
  if (nsAttr !== PAIN001_NAMESPACE) {
    if (typeof nsAttr === "string" && /^urn:iso:std:iso:20022:tech:xsd:pain\.001\.001\.\d{2}$/.test(nsAttr)) {
      return fail("unsupported_version", `only ${PAIN001_VERSION} is supported, got ${nsAttr.slice(nsAttr.lastIndexOf(":") + 1)}`);
    }
    return fail("wrong_namespace", `<Document> must declare namespace ${PAIN001_NAMESPACE}`);
  }

  const r = new Reader(prefix);
  const body = r.node(root, "CstmrCdtTrfInitn", "Document");
  const hdr = r.node(body, "GrpHdr", "Document/CstmrCdtTrfInitn");
  const msgId = r.text(hdr, "MsgId", "GrpHdr");
  const hdrCount = r.optText(hdr, "NbOfTxs", "GrpHdr");
  const hdrSum = r.optText(hdr, "CtrlSum", "GrpHdr");

  const pmtInfs = r.list(body, "PmtInf", "CstmrCdtTrfInitn");
  if (pmtInfs.length === 0) return fail("no_instructions", "at least one PmtInf is required");

  const warnings: string[] = [];
  const instructions: Instruction[] = [];
  const seenPair = new Set<string>();
  const seenUetr = new Map<string, string>();
  let total = 0n;

  for (const [pi, pmtInf] of pmtInfs.entries()) {
    const pw = `PmtInf[${pi}]`;
    const pmtInfId = r.text(pmtInf, "PmtInfId", pw);
    const debtorWallet = wallet(r.text(r.node(r.node(r.node(pmtInf, "DbtrAcct", pw), "Id", `${pw}/DbtrAcct`), "Othr", `${pw}/DbtrAcct/Id`), "Id", `${pw}/DbtrAcct/Id/Othr`), `${pw}/DbtrAcct/Id/Othr/Id`);
    const txs = r.list(pmtInf, "CdtTrfTxInf", pw);
    if (txs.length === 0) return fail("no_instructions", `${pw} has no CdtTrfTxInf`);

    let pmtTotal = 0n;
    for (const [ti, tx] of txs.entries()) {
      const tw = `${pw}/CdtTrfTxInf[${ti}]`;
      const pmtId = r.node(tx, "PmtId", tw);
      const endToEndId = r.text(pmtId, "EndToEndId", `${tw}/PmtId`);
      const instrId = r.optText(pmtId, "InstrId", `${tw}/PmtId`);
      const uetrRaw = r.optText(pmtId, "UETR", `${tw}/PmtId`);

      const pair = JSON.stringify([pmtInfId, endToEndId]);
      if (seenPair.has(pair)) {
        return fail("duplicate_instruction", `duplicate (PmtInfId, EndToEndId) = (${clip(pmtInfId)}, ${clip(endToEndId)}) in this file`);
      }
      seenPair.add(pair);

      let uetr: Instruction["uetr"];
      let uetrOrigin: Instruction["uetrOrigin"];
      if (uetrRaw !== undefined) {
        const hex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(uetrRaw) ? uuidToHex16(uetrRaw) : null;
        if (!hex || /^0x0{32}$/.test(hex)) return fail("uetr_invalid", `${tw}/PmtId/UETR "${clip(uetrRaw)}" is not a valid non-nil UUID`);
        uetr = hex;
        uetrOrigin = "file";
      } else {
        const source = instrId ?? endToEndId;
        uetr = deriveUetr(CHAIN_ID, source);
        uetrOrigin = "derived";
        warnings.push(`${tw}: no UETR in file; derived one from ${instrId !== undefined ? "InstrId" : "EndToEndId"} "${clip(source)}" (origin: derived)`);
      }
      const prior = seenUetr.get(uetr);
      if (prior !== undefined) {
        return fail("duplicate_uetr", `${tw} has the same UETR as ${prior}; a UETR identifies exactly one payment`);
      }
      seenUetr.set(uetr, tw);

      const amtNode = r.node(tx, "Amt", tw);
      const instd = r.req(amtNode, "InstdAmt", `${tw}/Amt`);
      const ccy = isNode(instd) ? instd["@_Ccy"] : undefined;
      if (ccy !== "QUSDC") return fail("currency_unsupported", `${tw}/Amt/InstdAmt/@Ccy must be "QUSDC", got "${clip(String(ccy))}"`);
      const amount = parseDecimalAmount(r.textOf(instd, `${tw}/Amt/InstdAmt`), { what: `${tw}/Amt/InstdAmt` });

      const creditorName = r.text(r.node(tx, "Cdtr", tw), "Nm", `${tw}/Cdtr`);
      const cdtrAcct = r.node(tx, "CdtrAcct", tw);
      const creditorWallet = wallet(
        r.text(r.node(r.node(cdtrAcct, "Id", `${tw}/CdtrAcct`), "Othr", `${tw}/CdtrAcct/Id`), "Id", `${tw}/CdtrAcct/Id/Othr`),
        `${tw}/CdtrAcct/Id/Othr/Id`,
      );

      const base: Omit<Instruction, "invoiceKey" | "instructionHash"> = {
        msgId,
        pmtInfId,
        endToEndId,
        ...(instrId !== undefined ? { instrId } : {}),
        uetr,
        uetrOrigin,
        debtorWallet,
        creditorWallet,
        creditorName,
        currency: "QUSDC",
        amount: amount.toString(),
      };
      instructions.push({
        invoiceKey: invoiceKeyOf(opts.ledgerId, msgId, pmtInfId, endToEndId),
        instructionHash: instructionHashOf(base),
        ...base,
      });
      pmtTotal += amount;
    }

    const pCount = r.optText(pmtInf, "NbOfTxs", pw);
    if (pCount !== undefined && nbOfTxs(pCount, `${pw}/NbOfTxs`) !== BigInt(txs.length)) {
      return fail("count_mismatch", `${pw}/NbOfTxs says ${pCount} but it contains ${txs.length} transactions`);
    }
    const pSum = r.optText(pmtInf, "CtrlSum", pw);
    if (pSum !== undefined && parseDecimalAmount(pSum, { allowZero: true, what: `${pw}/CtrlSum` }) !== pmtTotal) {
      return fail("ctrlsum_mismatch", `${pw}/CtrlSum ${pSum} does not equal the sum of its instructions`);
    }
    total += pmtTotal;
  }

  if (hdrCount !== undefined && nbOfTxs(hdrCount, "GrpHdr/NbOfTxs") !== BigInt(instructions.length)) {
    return fail("count_mismatch", `GrpHdr/NbOfTxs says ${hdrCount} but the file contains ${instructions.length} transactions`);
  }
  if (hdrSum !== undefined && parseDecimalAmount(hdrSum, { allowZero: true, what: "GrpHdr/CtrlSum" }) !== total) {
    return fail("ctrlsum_mismatch", `GrpHdr/CtrlSum ${hdrSum} does not equal the sum of all instructions`);
  }

  const batch: Batch = {
    batchId: batchIdOf(msgId, instructions.map((i) => i.instructionHash)),
    msgId,
    version: PAIN001_VERSION,
    source: opts.source,
    ...(opts.source === "gateway" ? { gatewayRecordId: opts.gatewayRecordId as string } : {}),
    instructions,
  };
  return { batch, warnings };
}
