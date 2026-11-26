// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ReportAnchor} from "../src/ReportAnchor.sol";

/// @title Deploy
/// @notice Deploys `ReportAnchor` and logs its address.
/// @dev Reads nothing secret. The signer is supplied by the operator on the command line
///      (`--account <keystore>`, `--ledger`, or `--unlocked --sender <addr>` on a local node);
///      `vm.startBroadcast()` with no argument uses exactly that signer. Nothing is sent unless
///      `--broadcast` is also passed.
contract Deploy is Script {
    /// @notice Deploy a fresh `ReportAnchor`.
    /// @return deployed The deployed contract.
    function run() external returns (ReportAnchor deployed) {
        vm.startBroadcast();
        deployed = new ReportAnchor();
        vm.stopBroadcast();

        console.log("chainid        :", block.chainid);
        console.log("ReportAnchor   :", address(deployed));
        console.log("VERSION        :", deployed.VERSION());
    }
}
