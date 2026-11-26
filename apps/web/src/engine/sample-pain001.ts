import { PAYER, DEBTOR_NAME, SEEDS, type InvoiceSeed } from "./fixtures";
import { formatQusdc } from "../lib/format";

export interface SampleLine {
  msgId?: string;
  pmtInfId: string;
  endToEndId: string;
  uetr: string;
  creditorName: string;
  creditorWallet: string;
  /** base units */
  amount: bigint;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function txXml(s: SampleLine): string {
  return `      <CdtTrfTxInf>
        <PmtId>
          <InstrId>${esc(s.endToEndId)}-I</InstrId>
          <EndToEndId>${esc(s.endToEndId)}</EndToEndId>
          <UETR>${s.uetr}</UETR>
        </PmtId>
        <Amt><InstdAmt Ccy="QUSDC">${formatQusdc(s.amount, { group: false })}</InstdAmt></Amt>
        <Cdtr><Nm>${esc(s.creditorName)}</Nm></Cdtr>
        <CdtrAcct><Id><Othr><Id>${s.creditorWallet}</Id></Othr></Id></CdtrAcct>
      </CdtTrfTxInf>`;
}

function pmtInf(id: string, debtorName: string, debtorWallet: string, rows: SampleLine[]): string {
  return `    <PmtInf>
      <PmtInfId>${esc(id)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <Dbtr><Nm>${esc(debtorName)}</Nm></Dbtr>
      <DbtrAcct><Id><Othr><Id>${debtorWallet}</Id></Othr></Id></DbtrAcct>
${rows.map(txXml).join("\n")}
    </PmtInf>`;
}

/** A pain.001.001.09 document from plain rows. Used by the fixture sample and by the live "make a sample file" form. */
export function buildPain001(a: { msgId: string; debtorName: string; debtorWallet: string; createdAt: string; groups: Array<{ pmtInfId: string; rows: SampleLine[] }> }): string {
  const count = a.groups.reduce((n, g) => n + g.rows.length, 0);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${esc(a.msgId)}</MsgId>
      <CreDtTm>${a.createdAt}</CreDtTm>
      <NbOfTxs>${count}</NbOfTxs>
      <InitgPty><Nm>${esc(a.debtorName)}</Nm></InitgPty>
    </GrpHdr>
${a.groups.map((g) => pmtInf(g.pmtInfId, a.debtorName, a.debtorWallet, g.rows)).join("\n")}
  </CstmrCdtTrfInitn>
</Document>
`;
}

const line = (s: InvoiceSeed): SampleLine => ({ ...s });

/**
 * A pain.001.001.09 file that carries INV-A and INV-B (already on the S1 ledger: importing them again changes
 * nothing) plus INV-C, a new invoice. Shows that import is idempotent. Fixture addresses only.
 */
export const SAMPLE_PAIN001 = buildPain001({
  msgId: "RW-2026-11-001",
  debtorName: DEBTOR_NAME,
  debtorWallet: PAYER,
  createdAt: "2026-11-26T09:00:00Z",
  groups: [
    { pmtInfId: "PMT-1-KESTREL", rows: [line(SEEDS.A), line(SEEDS.B)] },
    { pmtInfId: "PMT-2-HALDEN", rows: [line(SEEDS.C)] },
  ],
});
