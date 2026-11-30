/** Pinned facts. See docs/SPEC.md §1. QUSDC address is from the QIE developer portal (https://www.qie.digital/developers). */
export const CHAIN_ID = 1990 as const;
export const QUSDC = "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5" as const;
export const QUSDC_DECIMALS = 6 as const;
export const MIN_CONFIRMATIONS = 2 as const;
export const RPC_URLS = ["https://rpc1mainnet.qie.digital", "https://evm-rpc.qie.digital"] as const;
export const EXPLORER_URL = "https://mainnet.qie.digital";

/**
 * The ONE ReportAnchor contract on QIE mainnet (docs/SPEC.md §1, §7). Pinned like QUSDC: a report naming any other
 * contract is rejected, because the address inside a report is attacker-controlled input and a lookalike contract
 * (even with identical runtime code and constructor-written storage) could "anchor" a forged report.
 * `null` until the contract is deployed; set it in the same commit that records the deployment.
 */
// Deployed to QIE mainnet on 2026-11-30: tx 0x652ee780ae4566be7759b812a3fcae1447d6fee036872b6008558c89f34dec21,
// block 12291250, deployer 0xb3704310e72538342b0cb28ee41d62e77d64f7be. VERSION() = "remitweft.anchor/v1"; runtime
// bytecode identical to contracts/src/ReportAnchor.sol compiled with this repository's foundry.toml.
export const REPORT_ANCHOR: `0x${string}` | null = "0x1c7cf660bd5e858360e261cab59f3cd1638f8bc0";

export const TRANSFER_TOPIC0 = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as const;
export const TRANSFER_SELECTOR = "0xa9059cbb" as const;
/** "RWFT": marks the 16 bytes after it as an instruction UETR. */
export const REF_TAG = "0x52574654" as const;
/** transfer(address,uint256) calldata = 4 + 32 + 32 bytes; with a reference suffix = +20. */
export const TRANSFER_CALLDATA_BYTES = 68 as const;
export const REFERENCED_CALLDATA_BYTES = 88 as const;

export const REPORT_SCHEMA = "remitweft.report/v1" as const;
export const PAIN001_VERSION = "pain.001.001.09" as const;
export const BASIS_TREASURY_DECISION = 1 as const;
