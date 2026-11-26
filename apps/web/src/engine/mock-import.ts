import { XMLParser, XMLValidator } from "fast-xml-parser";
import { CHAIN_ID, deriveUetr, instructionHashOf, invoiceKeyOf, uuidToHex16, type Address, type Hex32, type Instruction } from "@remitweft/core";
import { isAddress } from "viem";
import { formatQusdc, parseQusdc } from "../lib/format";

type Node = Record<string, unknown>;
const asArray = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string => {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return String((v as Node)["#text"] ?? "").trim();
  return String(v).trim();
};
const get = (o: unknown, ...path: string[]): unknown => path.reduce<unknown>((a, k) => (a && typeof a === "object" ? (a as Node)[k] : undefined), o);

export type ParsedPain001 = { ok: true; msgId: string; instructions: Instruction[] } | { ok: false; error: string };

/**
 * MOCK pain.001.001.09 reader: structural only (the real parser lives in packages/core).
 * Errors are plain sentences a treasurer can act on.
 */
export function parsePain001(xml: string, ledgerId: Hex32, defaultDebtor: Address): ParsedPain001 {
  if (xml.trim() === "") return { ok: false, error: "The file is empty." };
  const valid = XMLValidator.validate(xml);
  if (valid !== true) return { ok: false, error: `This isn't well-formed XML: ${valid.err.msg} (line ${valid.err.line}).` };

  const doc = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    isArray: (name) => name === "PmtInf" || name === "CdtTrfTxInf",
  }).parse(xml) as Node;

  const root = get(doc, "Document", "CstmrCdtTrfInitn");
  if (!root) return { ok: false, error: "This isn't a pain.001 file: no <CstmrCdtTrfInitn> inside <Document>. RemitWeft reads pain.001.001.09." };
  const msgId = text(get(root, "GrpHdr", "MsgId"));
  if (!msgId) return { ok: false, error: "The group header has no <MsgId>." };

  const pmts = asArray(get(root, "PmtInf") as Node[] | undefined);
  if (pmts.length === 0) return { ok: false, error: "No <PmtInf> payment blocks found." };

  const out: Instruction[] = [];
  let n = 0;
  for (const p of pmts) {
    const pmtInfId = text(get(p, "PmtInfId"));
    if (!pmtInfId) return { ok: false, error: "A payment block has no <PmtInfId>." };
    const debtorRaw = text(get(p, "DbtrAcct", "Id", "Othr", "Id"));
    const debtorWallet = debtorRaw && isAddress(debtorRaw, { strict: false }) ? (debtorRaw.toLowerCase() as Address) : defaultDebtor;
    const txs = asArray(get(p, "CdtTrfTxInf") as Node[] | undefined);
    if (txs.length === 0) return { ok: false, error: `Payment block ${pmtInfId} has no <CdtTrfTxInf> payments.` };
    for (const t of txs) {
      n += 1;
      const endToEndId = text(get(t, "PmtId", "EndToEndId"));
      if (!endToEndId) return { ok: false, error: `Payment ${n} (in ${pmtInfId}) has no <EndToEndId>.` };
      const instrId = text(get(t, "PmtId", "InstrId")) || undefined;

      const amt = get(t, "Amt", "InstdAmt");
      const ccy = typeof amt === "object" && amt ? String((amt as Node)["@_Ccy"] ?? "") : "";
      if (ccy && !["QUSDC", "USDC", "USD"].includes(ccy)) return { ok: false, error: `${endToEndId}: currency ${ccy} isn't supported. RemitWeft settles in QUSDC.` };
      const parsed = parseQusdc(text(amt));
      if (!parsed.ok) return { ok: false, error: `${endToEndId}: the amount "${text(amt)}" isn't valid. ${parsed.error}` };
      if (parsed.units <= 0n) return { ok: false, error: `${endToEndId}: the amount must be greater than ${formatQusdc(0n)}.` };

      const creditorName = text(get(t, "Cdtr", "Nm"));
      if (!creditorName) return { ok: false, error: `${endToEndId}: no creditor name (<Cdtr><Nm>).` };
      const wallet = text(get(t, "CdtrAcct", "Id", "Othr", "Id"));
      if (!isAddress(wallet, { strict: false })) {
        return { ok: false, error: `${endToEndId}: the creditor account "${wallet || "(missing)"}" isn't a 0x wallet address. Put the wallet in <CdtrAcct><Id><Othr><Id>.` };
      }

      const uetrRaw = text(get(t, "PmtId", "UETR"));
      let uetr = uetrRaw ? uuidToHex16(uetrRaw) : null;
      if (uetrRaw && !uetr) return { ok: false, error: `${endToEndId}: the UETR "${uetrRaw}" isn't a UUID.` };
      const origin: Instruction["uetrOrigin"] = uetr ? "file" : "derived";
      uetr = uetr ?? deriveUetr(CHAIN_ID, instrId ?? endToEndId);

      const rest = {
        msgId,
        pmtInfId,
        endToEndId,
        ...(instrId ? { instrId } : {}),
        uetr,
        uetrOrigin: origin,
        debtorWallet,
        creditorWallet: wallet.toLowerCase() as Address,
        creditorName,
        currency: "QUSDC" as const,
        amount: parsed.units.toString(),
      };
      out.push({ invoiceKey: invoiceKeyOf(ledgerId, msgId, pmtInfId, endToEndId), instructionHash: instructionHashOf(rest), ...rest });
    }
  }
  return { ok: true, msgId, instructions: out };
}
