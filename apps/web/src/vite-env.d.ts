/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** the deployed ReportAnchor on QIE mainnet. Unset until it is deployed: anchoring is then off in "Your ledger". */
  readonly VITE_ANCHOR_ADDRESS?: string;
  /** tests only: comma-separated JSON-RPC URLs that replace the pinned QIE RPCs */
  readonly VITE_RPC_URLS?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
