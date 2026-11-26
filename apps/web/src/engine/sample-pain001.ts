import { PAYER, DEBTOR_NAME, SEEDS, type InvoiceSeed } from "./fixtures";
import { formatQusdc } from "../lib/format";

function txXml(s: InvoiceSeed): string {
  return `      <CdtTrfTxInf>
        <PmtId>
          <InstrId>${s.endToEndId}-I</InstrId>
          <EndToEndId>${s.endToEndId}</EndToEndId>
          <UETR>${s.uetr}</UETR>
        </PmtId>
        <Amt><InstdAmt Ccy="QUSDC">${formatQusdc(s.amount, { group: false })}</InstdAmt></Amt>
        <Cdtr><Nm>${s.creditorName}</Nm></Cdtr>
        <CdtrAcct><Id><Othr><Id>${s.creditorWallet}</Id></Othr></Id></CdtrAcct>
      </CdtTrfTxInf>`;
}

function pmtInf(id: string, rows: InvoiceSeed[]): string {
  return `    <PmtInf>
      <PmtInfId>${id}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <Dbtr><Nm>${DEBTOR_NAME}</Nm></Dbtr>
      <DbtrAcct><Id><Othr><Id>${PAYER}</Id></Othr></Id></DbtrAcct>
${rows.map(txXml).join("\n")}
    </PmtInf>`;
}

/**
 * A pain.001.001.09 file that carries INV-A and INV-B (already on the S1 ledger: importing them again changes
 * nothing) plus INV-C, a new invoice. Shows that import is idempotent.
 */
export const SAMPLE_PAIN001 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>RW-2026-11-001</MsgId>
      <CreDtTm>2026-11-26T09:00:00Z</CreDtTm>
      <NbOfTxs>3</NbOfTxs>
      <InitgPty><Nm>${DEBTOR_NAME}</Nm></InitgPty>
    </GrpHdr>
${pmtInf("PMT-KESTREL-01", [SEEDS.A, SEEDS.B])}
${pmtInf("PMT-HALDEN-01", [SEEDS.C])}
  </CstmrCdtTrfInitn>
</Document>
`;
