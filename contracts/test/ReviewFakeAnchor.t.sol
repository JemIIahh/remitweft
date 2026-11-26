// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ReportAnchor} from "../src/ReportAnchor.sol";

/// @dev Kept regression test for WHY verifiers pin the ADDRESS of the one canonical ReportAnchor
///      deployment (`REPORT_ANCHOR` in packages/core/src/constants.ts) and never trust "a contract
///      that has code and returns the hash". It comes from the independent security review (R1).
///      Anyone can deploy a contract that answers ReportAnchor's view ABI for any ledger id, and
///      anyone can even deploy byte-identical runtime code whose storage was forged by its
///      constructor. So neither the ABI nor the code hash proves who wrote an anchor or a payer
///      binding; only the address of the real deployment does.
contract FakeAnchor {
    mapping(bytes32 ledgerId => mapping(uint64 seq => bytes32 reportHash)) public anchorOf;
    mapping(bytes32 ledgerId => uint64 seq) public latestSeq;

    function set(bytes32 ledgerId, uint64 seq, bytes32 reportHash) external {
        anchorOf[ledgerId][seq] = reportHash;
        if (seq > latestSeq[ledgerId]) latestSeq[ledgerId] = seq;
    }
}

contract ReviewFakeAnchorTest is Test {
    address internal treasury = makeAddr("treasury");
    address internal outsider = makeAddr("outsider");
    bytes32 internal constant SALT = keccak256("remitweft/test/salt");
    bytes32 internal constant FORGED = keccak256("forged-report");

    function test_fakeAnchorAnswersForTheTreasuryLedgerWithoutTheTreasury() public {
        ReportAnchor real = new ReportAnchor();
        FakeAnchor fake = new FakeAnchor();
        bytes32 ledgerId = real.ledgerIdFor(treasury, SALT);

        vm.prank(outsider);
        fake.set(ledgerId, 1, FORGED);

        // Through the ReportAnchor interface, the fake is indistinguishable at the ABI level.
        ReportAnchor viaAbi = ReportAnchor(address(fake));
        assertEq(viaAbi.anchorOf(ledgerId, 1), FORGED);
        assertEq(viaAbi.latestSeq(ledgerId), 1);
        assertGt(address(fake).code.length, 0);
        // The real registry never saw the treasury anchor anything.
        assertEq(real.anchorOf(ledgerId, 1), bytes32(0));
    }

    /// Pinning the runtime CODE HASH is not enough either: init code can write arbitrary storage
    /// and then return ReportAnchor's exact runtime code. Only pinning the ADDRESS of the one
    /// canonical deployment closes this.
    function test_codehashPinIsNotEnough_lookalikeWithForgedAnchorStorage() public {
        ReportAnchor genuine = new ReportAnchor();
        bytes32 ledgerId = genuine.ledgerIdFor(treasury, SALT);

        vm.prank(outsider);
        address lookalike =
            address(new LookalikeDeployer(type(ReportAnchor).runtimeCode, ledgerId, FORGED));

        assertEq(lookalike.codehash, address(genuine).codehash); // byte-identical runtime code
        assertEq(ReportAnchor(lookalike).anchorOf(ledgerId, 1), FORGED); // ...holding a forged anchor
        assertEq(ReportAnchor(lookalike).latestSeq(ledgerId), 1);
        assertEq(genuine.anchorOf(ledgerId, 1), bytes32(0));
    }

    /// The same forgery works for payer bindings, so "the wallet bound itself" is only a fact
    /// about the pinned deployment. A lookalike can claim any wallet is bound to any ledger.
    function test_codehashPinIsNotEnough_lookalikeWithForgedPayerBinding() public {
        ReportAnchor genuine = new ReportAnchor();
        bytes32 ledgerId = genuine.ledgerIdFor(treasury, SALT);
        address victimWallet = makeAddr("victim-customer-wallet");

        vm.prank(outsider);
        address lookalike = address(
            new LookalikePayerDeployer(type(ReportAnchor).runtimeCode, victimWallet, ledgerId)
        );

        assertEq(lookalike.codehash, address(genuine).codehash);
        assertEq(ReportAnchor(lookalike).ledgerOfPayer(victimWallet), ledgerId); // forged
        assertEq(genuine.ledgerOfPayer(victimWallet), bytes32(0)); // the victim never bound
    }
}

/// @dev Constructor pre-populates ReportAnchor's storage layout (slot 0: _latestSeq, slot 1:
///      _anchors), then returns ReportAnchor's runtime code as the deployed code. No cheatcodes:
///      this works on any EVM chain.
contract LookalikeDeployer {
    constructor(bytes memory runtime, bytes32 ledgerId, bytes32 forged) {
        bytes32 seqSlot = keccak256(abi.encode(ledgerId, uint256(0)));
        bytes32 inner = keccak256(abi.encode(ledgerId, uint256(1)));
        bytes32 anchorSlot = keccak256(abi.encode(uint256(1), inner));
        assembly {
            sstore(seqSlot, 1)
            sstore(anchorSlot, forged)
            return(add(runtime, 0x20), mload(runtime))
        }
    }
}

/// @dev Same trick for slot 2 (_ledgerOfPayer): forges "payer is bound to ledgerId".
contract LookalikePayerDeployer {
    constructor(bytes memory runtime, address payer, bytes32 ledgerId) {
        bytes32 bindingSlot = keccak256(abi.encode(payer, uint256(2)));
        assembly {
            sstore(bindingSlot, ledgerId)
            return(add(runtime, 0x20), mload(runtime))
        }
    }
}
