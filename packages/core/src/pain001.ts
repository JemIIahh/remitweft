import { XMLParser, XMLValidator } from "fast-xml-parser";
import { isAddress } from "viem";
import { canonicalJson } from "./canonical.js";
import { CHAIN_ID, PAIN001_VERSION, QUSDC_DECIMALS } from "./constants.js";
import { instructionHashOf, invoiceKeyOf, keccakUtf8 } from "./hash.js";
import { deriveUetr, uuidToHex16 } from "./reference.js";
import { displayText } from "./report.js";
import type { Address, Batch, Hex32, Instruction, InstructionSource } from "./types.js";

/**
 * pain.001.001.09 parser: ISO 20022 CustomerCreditTransferInitiation, the subset RemitWeft reconciles.
 *
 * IMPORTANT LIMITATION. This is STRUCTURAL validation only: required elements are present, amounts and
 * wallets are well-formed, control totals add up and identifiers are unique. It does NOT validate against
 * the official XSD (the same limitation as the QIE gateway's `schemaPack: "structural"`). A file this
 * parser accepts is not thereby a schema-valid pain.001, and nothing here means the QIE gateway processed it.
 *
 * One reading of the document. fast-xml-parser is the single source of truth for what the file says: it runs with
 * entity expansion OFF, and every string we keep is decoded once, strictly, after extraction (five predefined
 * entities + legal numeric references; anything else is `bad_entity`). Nothing is ever pre-stripped or rewritten:
 * the raw-text checks only refuse (DOCTYPE/ENTITY anywhere, CDATA, processing instructions other than a leading
 * XML declaration, child elements inside a value). Wallets, UETRs, amounts and counts are plain ASCII, so any
 * character reference in them is refused rather than decoded.
 */

export const PAIN001_NAMESPACE = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.09";

/** Hard cap on input size (characters). Instruction files for a treasury run are a few KB. */
export const MAX_PAIN001_CHARS = 5_000_000;
/**
 * Largest instruction amount the PARSER accepts, in base units (10^30): far above any real payment. The engine's
 * own bound (importBatch, checkReportRules) is uint256 max, the EIP-712 `amount` type; this sanity cap is stricter,
 * so every amount the parser lets through is one the engine accepts (pinned by a test in report-strict.test.ts).
 */
export const MAX_AMOUNT_BASE_UNITS = 10n ** 30n;
/** Sanity cap for any single text field. ISO limits are shorter (35/140); we only guard against abuse. */
const MAX_FIELD_CHARS = 256;

export type Pain001ErrorCode =
  | "input_too_large"
  | "xml_malformed"
  | "doctype_forbidden"
  | "unsupported_xml_feature"
  | "forbidden_character"
  | "bad_entity"
  | "entity_in_plain_field"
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

/** a quoted file value inside a message: escaped (displayText) and cut to 40 code points */
const clip = (s: string) => displayText(s, 40);

/** XML 1.0 `Char` production: the only code points a character reference may name. */
const isXmlChar = (cp: number) =>
  cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);

/**
 * Characters that must never reach a terminal or a review screen from an imported file: C0 controls (ESC, CR, LF, TAB,
 * NUL...), DEL and the C1 controls (incl. the 8-bit CSI), Arabic letter mark, zero-width and bidirectional marks and
 * embeddings (U+200B-200F, U+202A-202E), line/paragraph separators, the invisible operators and isolates
 * (U+2060-206F), BOM/ZWNBSP, interlinear annotation anchors and the invisible tag characters. Ordinary letters in any
 * script (é, ü, 株式会社, Ελληνικά, مرحبا) and ordinary spaces are fine. Note U+200D (ZWJ) is refused too, which also
 * breaks emoji ZWJ sequences: acceptable for the identifiers and names of a payment instruction.
 */
const FORBIDDEN_CHAR = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
const cpLabel = (cp: number) => "U+" + cp.toString(16).toUpperCase().padStart(4, "0");

/** Refuses forbidden or non-XML characters. Names the field and the code point, never echoes the character itself. */
function checkText(s: string, where: string): void {
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (FORBIDDEN_CHAR.test(ch) || !isXmlChar(cp)) {
      return fail("forbidden_character", `${where} contains a forbidden character (${cpLabel(cp)}): control, bidirectional, invisible and non-XML characters are not allowed`);
    }
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * Strict, single-pass reference decoder, applied to each string AFTER fast-xml-parser has extracted it (the parser
 * runs with entity expansion off, so it never decodes anything itself). Allowed: the five predefined entities and
 * numeric character references naming a legal XML character. Anything else (`&nbsp;`, `&copy;`, an undefined
 * `&xxe;`, a bare `&`, `&#0;`) is an error. One pass over the input, output never rescanned: `&amp;lt;` -> `&lt;`.
 */
function decodeReferences(raw: string, where: string): string {
  return raw.replace(/&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9A-Fa-f]{1,6}));|&/g, (m, named: string | undefined, dec: string | undefined, hex: string | undefined, offset: number) => {
    if (named !== undefined) return NAMED_ENTITIES[named] as string;
    if (dec === undefined && hex === undefined) {
      return fail("bad_entity", `${where}: undefined or malformed entity reference near "${clip(raw.slice(offset, offset + 12))}" (only &amp; &lt; &gt; &quot; &apos; and numeric references are allowed)`);
    }
    const cp = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex as string, 16);
    if (cp <= 0x10ffff && FORBIDDEN_CHAR.test(String.fromCodePoint(cp))) {
      return fail("forbidden_character", `${where} contains a reference to a forbidden character (${cpLabel(cp)}): control, bidirectional and invisible characters are not allowed`);
    }
    if (!isXmlChar(cp)) return fail("bad_entity", `${where}: ${m} is not a legal XML character`);
    return String.fromCodePoint(cp);
  });
}

/**
 * Pre-parse refusals. These are plain substring tests on the exact text the parser will receive: they look and
 * reject, they never strip or rewrite anything, so there is no second reading of the document to disagree with the
 * parser. They deliberately over-reject (a forbidden token inside a comment still refuses the file).
 */
function rejectUnsupportedMarkup(text: string): void {
  if (/<!\s*(DOCTYPE|ENTITY)/i.test(text)) return fail("doctype_forbidden", "DOCTYPE and ENTITY declarations are not allowed");
  if (/<!\[CDATA\[/i.test(text)) return fail("unsupported_xml_feature", "CDATA sections are not supported");
  const declared = /^<\?xml(?:\s|\?>)/.test(text);
  if (text.split("<?").length - 1 > (declared ? 1 : 0)) {
    return fail("unsupported_xml_feature", "processing instructions are not supported (only a leading <?xml ...?> declaration)");
  }
}

/**
 * Trims XML whitespace only (space, tab, CR, LF). Never JavaScript's `trim()` (which fast-xml-parser's own
 * `trimValues` uses): that also strips BOM, NBSP, U+2028/2029 and the Unicode spaces, so those characters would vanish
 * before any check saw them and the stored value would differ from what another XML reader gets.
 */
const trimXmlWhitespace = (s: string) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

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
    if (typeof v === "string" && trimXmlWhitespace(v) === "") return fail("missing_element", `${where}/${name} is empty`);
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

  /** Required, non-empty text with references decoded. Leaf elements with attributes (e.g. Ccy) expose their text as `#text`. */
  text(node: Node, name: string, where: string): string {
    return this.textOf(this.req(node, name, where), `${where}/${name}`);
  }

  optText(node: Node, name: string, where: string): string | undefined {
    const v = this.opt(node, name, where);
    return v === undefined ? undefined : this.textOf(v, `${where}/${name}`);
  }

  /** Like `text`, for fields that are plain ASCII by definition (wallets, UETR, amounts, counts): any `&` at all is refused. */
  plain(node: Node, name: string, where: string): string {
    return this.textOf(this.req(node, name, where), `${where}/${name}`, "plain");
  }

  optPlain(node: Node, name: string, where: string): string | undefined {
    const v = this.opt(node, name, where);
    return v === undefined ? undefined : this.textOf(v, `${where}/${name}`, "plain");
  }

  textOf(v: unknown, where: string, mode: "decoded" | "plain" = "decoded"): string {
    let raw: string | null = null;
    if (typeof v === "string") raw = v;
    else if (isNode(v)) {
      // a value element may carry text and attributes only; child elements inside it would make "its text" ambiguous
      for (const k of Object.keys(v)) {
        if (k !== "#text" && !k.startsWith("@_")) return fail("unsupported_xml_feature", `${where} must contain only text, not child elements`);
      }
      if (typeof v["#text"] === "string") raw = v["#text"];
    }
    if (raw === null) return fail("empty_field", `${where} must be a text element`);
    raw = trimXmlWhitespace(raw);
    if (raw.length === 0) return fail("empty_field", `${where} is empty`);
    let out = raw;
    if (mode === "plain") {
      if (raw.includes("&")) return fail("entity_in_plain_field", `${where} must be plain text; character references are not allowed here`);
    } else {
      out = decodeReferences(raw, where);
    }
    checkText(out, where); // after decoding, so a reference cannot smuggle in what a raw character could not
    if (out.length > MAX_FIELD_CHARS) return fail("field_too_long", `${where} is longer than ${MAX_FIELD_CHARS} characters`);
    return out;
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
    return fail("source_invalid", `unknown instruction source "${displayText(opts.source)}"`);
  }
  if (opts.source === "gateway") {
    if (!opts.gatewayRecordId) return fail("gateway_record_missing", 'source "gateway" requires a gatewayRecordId');
  } else if (opts.gatewayRecordId !== undefined) {
    return fail("source_invalid", 'gatewayRecordId is only allowed with source "gateway"');
  }

  const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  // XXE / entity-expansion defence and feature refusal, on the raw text, before anything is parsed
  rejectUnsupportedMarkup(text);
  let tree: Node;
  try {
    const wellFormed = XMLValidator.validate(text);
    if (wellFormed !== true) {
      return fail("xml_malformed", `not well-formed XML: ${displayText(wellFormed.err.msg, 160)} (line ${Number(wellFormed.err.line)})`);
    }
    tree = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      parseTagValue: false, // keep every value a string: no number coercion, leading zeros preserved
      parseAttributeValue: false,
      trimValues: false, // we trim ASCII XML whitespace ourselves (trimXmlWhitespace), so nothing else is silently stripped
      processEntities: false, // the parser decodes NOTHING; decodeReferences() does it once, strictly, on what we extract
      htmlEntities: false,
      isArray: (name) => /(^|:)(PmtInf|CdtTrfTxInf)$/.test(name),
    }).parse(text) as Node;
  } catch (e) {
    if (e instanceof Pain001Error) throw e;
    return fail("xml_malformed", `the XML parser refused the document: ${displayText(e instanceof Error ? e.message : String(e), 160)}`);
  }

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
      return fail("unsupported_version", `only ${PAIN001_VERSION} is supported, got ${displayText(nsAttr.slice(nsAttr.lastIndexOf(":") + 1), 40)}`);
    }
    return fail("wrong_namespace", `<Document> must declare namespace ${PAIN001_NAMESPACE}`);
  }

  const r = new Reader(prefix);
  const body = r.node(root, "CstmrCdtTrfInitn", "Document");
  const hdr = r.node(body, "GrpHdr", "Document/CstmrCdtTrfInitn");
  const msgId = r.text(hdr, "MsgId", "GrpHdr");
  const hdrCount = r.optPlain(hdr, "NbOfTxs", "GrpHdr");
  const hdrSum = r.optPlain(hdr, "CtrlSum", "GrpHdr");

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
    const debtorWallet = wallet(r.plain(r.node(r.node(r.node(pmtInf, "DbtrAcct", pw), "Id", `${pw}/DbtrAcct`), "Othr", `${pw}/DbtrAcct/Id`), "Id", `${pw}/DbtrAcct/Id/Othr`), `${pw}/DbtrAcct/Id/Othr/Id`);
    const txs = r.list(pmtInf, "CdtTrfTxInf", pw);
    if (txs.length === 0) return fail("no_instructions", `${pw} has no CdtTrfTxInf`);

    let pmtTotal = 0n;
    for (const [ti, tx] of txs.entries()) {
      const tw = `${pw}/CdtTrfTxInf[${ti}]`;
      const pmtId = r.node(tx, "PmtId", tw);
      const endToEndId = r.text(pmtId, "EndToEndId", `${tw}/PmtId`);
      const instrId = r.optText(pmtId, "InstrId", `${tw}/PmtId`);
      const uetrRaw = r.optPlain(pmtId, "UETR", `${tw}/PmtId`);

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
      const amount = parseDecimalAmount(r.textOf(instd, `${tw}/Amt/InstdAmt`, "plain"), { what: `${tw}/Amt/InstdAmt` });

      const creditorName = r.text(r.node(tx, "Cdtr", tw), "Nm", `${tw}/Cdtr`);
      const cdtrAcct = r.node(tx, "CdtrAcct", tw);
      const creditorWallet = wallet(
        r.plain(r.node(r.node(cdtrAcct, "Id", `${tw}/CdtrAcct`), "Othr", `${tw}/CdtrAcct/Id`), "Id", `${tw}/CdtrAcct/Id/Othr`),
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

    const pCount = r.optPlain(pmtInf, "NbOfTxs", pw);
    if (pCount !== undefined && nbOfTxs(pCount, `${pw}/NbOfTxs`) !== BigInt(txs.length)) {
      return fail("count_mismatch", `${pw}/NbOfTxs says ${displayText(pCount, 40)} but it contains ${txs.length} transactions`);
    }
    const pSum = r.optPlain(pmtInf, "CtrlSum", pw);
    if (pSum !== undefined && parseDecimalAmount(pSum, { allowZero: true, what: `${pw}/CtrlSum` }) !== pmtTotal) {
      return fail("ctrlsum_mismatch", `${pw}/CtrlSum ${displayText(pSum, 40)} does not equal the sum of its instructions`);
    }
    total += pmtTotal;
  }

  if (hdrCount !== undefined && nbOfTxs(hdrCount, "GrpHdr/NbOfTxs") !== BigInt(instructions.length)) {
    return fail("count_mismatch", `GrpHdr/NbOfTxs says ${displayText(hdrCount, 40)} but the file contains ${instructions.length} transactions`);
  }
  if (hdrSum !== undefined && parseDecimalAmount(hdrSum, { allowZero: true, what: "GrpHdr/CtrlSum" }) !== total) {
    return fail("ctrlsum_mismatch", `GrpHdr/CtrlSum ${displayText(hdrSum, 40)} does not equal the sum of all instructions`);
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
