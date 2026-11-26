// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {ReportAnchor} from "../src/ReportAnchor.sol";

contract ReportAnchorTest is Test {
    ReportAnchor internal anchorC;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    bytes32 internal constant SALT = keccak256("remitweft/test/salt");
    bytes32 internal constant H1 = keccak256("report-1");
    bytes32 internal constant H2 = keccak256("report-2");
    bytes32 internal constant H3 = keccak256("report-3");

    // Mirror of the contract event so vm.expectEmit can match it.
    event Anchored(
        bytes32 indexed ledgerId, uint64 indexed seq, bytes32 reportHash, address indexed owner
    );

    event PayerBound(address indexed payer, bytes32 indexed ledgerId);

    function setUp() public {
        anchorC = new ReportAnchor();
    }

    // ---------------------------------------------------------------- happy path

    function test_happyPath_firstAnchorIsSeqOne() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);
        assertEq(anchorC.latestSeq(ledgerId), 0);
        assertEq(anchorC.anchorOf(ledgerId, 1), bytes32(0));

        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);

        assertEq(anchorC.latestSeq(ledgerId), 1);
        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), bytes32(0));
    }

    function test_happyPath_sequentialAnchors() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);

        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        anchorC.anchor(SALT, H2, 2);
        anchorC.anchor(SALT, H3, 3);
        vm.stopPrank();

        assertEq(anchorC.latestSeq(ledgerId), 3);
        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), H2);
        assertEq(anchorC.anchorOf(ledgerId, 3), H3);
    }

    function test_sameHashMayBeAnchoredTwiceAtDifferentSeqs() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);
        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        anchorC.anchor(SALT, H1, 2);
        vm.stopPrank();
        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), H1);
        assertEq(anchorC.latestSeq(ledgerId), 2);
    }

    function test_versionConstant() public view {
        assertEq(anchorC.VERSION(), "remitweft.anchor/v1");
    }

    // ---------------------------------------------------------------- ledgerId derivation

    function test_ledgerId_matchesKeccakAbiEncode() public view {
        assertEq(anchorC.ledgerIdFor(alice, SALT), keccak256(abi.encode(alice, SALT)));
    }

    /// Cross-check vector shared with packages/core (`ledgerIdOf`). Produced with:
    ///   cast keccak $(cast abi-encode "f(address,bytes32)" \
    ///     0x0000000000000000000000000000000000000001 \
    ///     0x0000000000000000000000000000000000000000000000000000000000000002)
    function test_ledgerId_crossCheckVector() public view {
        bytes32 expected = 0xe90b7bceb6e7df5418fb78d8ee546e97c83a08bbccc01a0644d599ccd2a7c2e0;
        address owner = address(0x0000000000000000000000000000000000000001);
        bytes32 salt = 0x0000000000000000000000000000000000000000000000000000000000000002;
        assertEq(anchorC.ledgerIdFor(owner, salt), expected);
    }

    function test_ledgerId_differsByOwnerAndBySalt() public view {
        bytes32 a = anchorC.ledgerIdFor(alice, SALT);
        assertTrue(a != anchorC.ledgerIdFor(bob, SALT));
        assertTrue(a != anchorC.ledgerIdFor(alice, keccak256("other-salt")));
    }

    // ---------------------------------------------------------------- ownership isolation

    /// Another sender using the same salt writes to a DIFFERENT ledger and never to the first.
    function test_onlyDerivingAddressExtendsItsLedger() public {
        bytes32 aliceLedger = anchorC.ledgerIdFor(alice, SALT);
        bytes32 bobLedger = anchorC.ledgerIdFor(bob, SALT);
        assertTrue(aliceLedger != bobLedger);

        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);

        // Bob reuses Alice's salt. Alice's ledger already has seq 1, but Bob's is empty,
        // so Bob must start at seq 1 and must not be able to touch Alice's ledger.
        vm.prank(bob);
        anchorC.anchor(SALT, H2, 1);

        assertEq(anchorC.latestSeq(aliceLedger), 1);
        assertEq(anchorC.anchorOf(aliceLedger, 1), H1);
        assertEq(anchorC.latestSeq(bobLedger), 1);
        assertEq(anchorC.anchorOf(bobLedger, 1), H2);

        // Bob continuing at seq 2 extends his own ledger only.
        vm.prank(bob);
        anchorC.anchor(SALT, H3, 2);
        assertEq(anchorC.latestSeq(aliceLedger), 1);
        assertEq(anchorC.latestSeq(bobLedger), 2);
        assertEq(anchorC.anchorOf(aliceLedger, 2), bytes32(0));
    }

    function test_strangerCannotUseAnotherOwnersSeqAsTheirOwn() public {
        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);

        // Bob's ledger is empty: seq 2 is a gap for him even though Alice is at 1.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 1, 2));
        anchorC.anchor(SALT, H2, 2);
    }

    // ---------------------------------------------------------------- sequencing

    function test_revert_gapInSequence() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 1, 2));
        anchorC.anchor(SALT, H1, 2);

        anchorC.anchor(SALT, H1, 1);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 2, 5));
        anchorC.anchor(SALT, H2, 5);
        vm.stopPrank();

        assertEq(anchorC.latestSeq(anchorC.ledgerIdFor(alice, SALT)), 1);
    }

    function test_revert_replayOfUsedSeq() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);

        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        anchorC.anchor(SALT, H2, 2);

        // Replaying seq 2 (even with the same hash) and rewriting seq 1 both fail.
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 3, 2));
        anchorC.anchor(SALT, H2, 2);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 3, 1));
        anchorC.anchor(SALT, H3, 1);
        vm.stopPrank();

        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), H2);
        assertEq(anchorC.latestSeq(ledgerId), 2);
    }

    function test_revert_seqZero() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 1, 0));
        anchorC.anchor(SALT, H1, 0);
    }

    function test_revert_seqMaxUint64() public {
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 1, type(uint64).max)
        );
        anchorC.anchor(SALT, H1, type(uint64).max);
    }

    // ---------------------------------------------------------------- zero hash

    function test_revert_zeroHash() public {
        vm.prank(alice);
        vm.expectRevert(ReportAnchor.EmptyHash.selector);
        anchorC.anchor(SALT, bytes32(0), 1);

        // A rejected zero hash must not consume the sequence number.
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);
        assertEq(anchorC.latestSeq(ledgerId), 0);

        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);
        assertEq(anchorC.latestSeq(ledgerId), 1);
    }

    function test_revert_zeroHashMidLedger() public {
        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        vm.expectRevert(ReportAnchor.EmptyHash.selector);
        anchorC.anchor(SALT, bytes32(0), 2);
        vm.stopPrank();
        assertEq(anchorC.latestSeq(anchorC.ledgerIdFor(alice, SALT)), 1);
    }

    // ---------------------------------------------------------------- append-only

    function test_appendOnly_oldAnchorsUnchangedByNewOnes() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);

        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        bytes32 before1 = anchorC.anchorOf(ledgerId, 1);

        anchorC.anchor(SALT, H2, 2);
        bytes32 before2 = anchorC.anchorOf(ledgerId, 2);

        anchorC.anchor(SALT, H3, 3);
        vm.stopPrank();

        assertEq(anchorC.anchorOf(ledgerId, 1), before1);
        assertEq(anchorC.anchorOf(ledgerId, 2), before2);
        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), H2);
        assertEq(anchorC.anchorOf(ledgerId, 3), H3);
    }

    function test_separateSaltsAreSeparateLedgersForOneOwner() public {
        bytes32 saltB = keccak256("second-ledger");
        bytes32 ledgerA = anchorC.ledgerIdFor(alice, SALT);
        bytes32 ledgerB = anchorC.ledgerIdFor(alice, saltB);

        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        anchorC.anchor(saltB, H2, 1);
        vm.stopPrank();

        assertEq(anchorC.anchorOf(ledgerA, 1), H1);
        assertEq(anchorC.anchorOf(ledgerB, 1), H2);
        assertEq(anchorC.latestSeq(ledgerA), 1);
        assertEq(anchorC.latestSeq(ledgerB), 1);
    }

    // ---------------------------------------------------------------- events

    function test_event_emittedWithAllFields() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);

        vm.expectEmit(true, true, true, true, address(anchorC));
        emit Anchored(ledgerId, 1, H1, alice);
        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);

        vm.expectEmit(true, true, true, true, address(anchorC));
        emit Anchored(ledgerId, 2, H2, alice);
        vm.prank(alice);
        anchorC.anchor(SALT, H2, 2);
    }

    function test_event_rawLogLayout() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);

        vm.recordLogs();
        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(anchorC));
        assertEq(logs[0].topics.length, 4);
        assertEq(logs[0].topics[0], keccak256("Anchored(bytes32,uint64,bytes32,address)"));
        assertEq(logs[0].topics[1], ledgerId);
        assertEq(logs[0].topics[2], bytes32(uint256(1)));
        assertEq(logs[0].topics[3], bytes32(uint256(uint160(alice))));
        assertEq(logs[0].data, abi.encode(H1)); // only reportHash is non-indexed
    }

    function test_event_notEmittedOnRevert() public {
        vm.recordLogs();
        vm.prank(alice);
        vm.expectRevert(ReportAnchor.EmptyHash.selector);
        anchorC.anchor(SALT, bytes32(0), 1);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    // ---------------------------------------------------------------- no value handling

    function test_rejectsPlainEtherAndUnknownCalls() public {
        vm.deal(alice, 1 ether);

        vm.prank(alice);
        (bool okSend,) = address(anchorC).call{value: 1 wei}("");
        assertFalse(okSend);

        vm.prank(alice);
        (bool okUnknown,) = address(anchorC).call(abi.encodeWithSignature("doesNotExist()"));
        assertFalse(okUnknown);

        // Not payable: a value-bearing call to a real function must also fail.
        vm.prank(alice);
        (bool okPayAnchor,) = address(anchorC).call{value: 1 wei}(
            abi.encodeCall(ReportAnchor.anchor, (SALT, H1, uint64(1)))
        );
        assertFalse(okPayAnchor);

        assertEq(address(anchorC).balance, 0);
    }

    // ---------------------------------------------------------------- fuzz

    function testFuzz_anchorStoresAndEmits(address sender, bytes32 salt, bytes32 hash) public {
        vm.assume(hash != bytes32(0));
        bytes32 ledgerId = keccak256(abi.encode(sender, salt));
        assertEq(anchorC.ledgerIdFor(sender, salt), ledgerId);

        vm.expectEmit(true, true, true, true, address(anchorC));
        emit Anchored(ledgerId, 1, hash, sender);
        vm.prank(sender);
        anchorC.anchor(salt, hash, 1);

        assertEq(anchorC.latestSeq(ledgerId), 1);
        assertEq(anchorC.anchorOf(ledgerId, 1), hash);
    }

    function testFuzz_wrongSeqAlwaysReverts(
        address sender,
        bytes32 salt,
        bytes32 hash,
        uint64 wrongSeq
    ) public {
        vm.assume(hash != bytes32(0));
        vm.assume(wrongSeq != 1);

        vm.prank(sender);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.SeqMismatch.selector, 1, wrongSeq));
        anchorC.anchor(salt, hash, wrongSeq);

        assertEq(anchorC.latestSeq(anchorC.ledgerIdFor(sender, salt)), 0);
    }

    /// Two senders with the same salt never collide, and a write by one never moves the other.
    function testFuzz_sendersWithSameSaltStayIsolated(
        address s1,
        address s2,
        bytes32 salt,
        bytes32 h1,
        bytes32 h2
    ) public {
        vm.assume(s1 != s2);
        vm.assume(h1 != bytes32(0) && h2 != bytes32(0));

        bytes32 l1 = anchorC.ledgerIdFor(s1, salt);
        bytes32 l2 = anchorC.ledgerIdFor(s2, salt);
        assertTrue(l1 != l2);

        vm.prank(s1);
        anchorC.anchor(salt, h1, 1);
        assertEq(anchorC.latestSeq(l2), 0);
        assertEq(anchorC.anchorOf(l2, 1), bytes32(0));

        vm.prank(s2);
        anchorC.anchor(salt, h2, 1);
        assertEq(anchorC.anchorOf(l1, 1), h1);
        assertEq(anchorC.anchorOf(l2, 1), h2);
    }

    /// A run of n anchors yields exactly seq 1..n, each readable, and nothing at n+1.
    function testFuzz_runOfAnchorsIsGapFree(address sender, bytes32 salt, uint8 n, bytes32 seed)
        public
    {
        n = uint8(bound(n, 1, 40));
        bytes32 ledgerId = anchorC.ledgerIdFor(sender, salt);

        vm.startPrank(sender);
        for (uint64 i = 1; i <= n; i++) {
            bytes32 h = keccak256(abi.encode(seed, i)); // never zero in practice
            anchorC.anchor(salt, h, i);
        }
        vm.stopPrank();

        assertEq(anchorC.latestSeq(ledgerId), n);
        for (uint64 i = 1; i <= n; i++) {
            assertEq(anchorC.anchorOf(ledgerId, i), keccak256(abi.encode(seed, i)));
        }
        assertEq(anchorC.anchorOf(ledgerId, uint64(n) + 1), bytes32(0));
    }

    // ---------------------------------------------------------------- payer binding

    function test_bindPayer_happyPathAndEvent() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);
        assertEq(anchorC.ledgerOfPayer(alice), bytes32(0));

        vm.expectEmit(true, true, false, true, address(anchorC));
        emit PayerBound(alice, ledgerId);
        vm.prank(alice);
        anchorC.bindPayer(ledgerId);

        assertEq(anchorC.ledgerOfPayer(alice), ledgerId);
    }

    function test_bindPayer_rawLogLayout() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);

        vm.recordLogs();
        vm.prank(alice);
        anchorC.bindPayer(ledgerId);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(anchorC));
        assertEq(logs[0].topics.length, 3);
        assertEq(logs[0].topics[0], keccak256("PayerBound(address,bytes32)"));
        assertEq(logs[0].topics[1], bytes32(uint256(uint160(alice))));
        assertEq(logs[0].topics[2], ledgerId);
        assertEq(logs[0].data.length, 0); // both fields are indexed
    }

    function test_ledgerOfPayer_unboundReadsZero() public view {
        assertEq(anchorC.ledgerOfPayer(alice), bytes32(0));
        assertEq(anchorC.ledgerOfPayer(address(0)), bytes32(0));
        assertEq(anchorC.ledgerOfPayer(address(anchorC)), bytes32(0));
    }

    function test_bindPayer_revert_zeroLedger() public {
        vm.prank(alice);
        vm.expectRevert(ReportAnchor.EmptyLedger.selector);
        anchorC.bindPayer(bytes32(0));

        // A rejected zero ledger must not consume the one-time binding.
        assertEq(anchorC.ledgerOfPayer(alice), bytes32(0));
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);
        vm.prank(alice);
        anchorC.bindPayer(ledgerId);
        assertEq(anchorC.ledgerOfPayer(alice), ledgerId);
    }

    function test_bindPayer_revert_secondBindToSameLedger() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);

        vm.startPrank(alice);
        anchorC.bindPayer(ledgerId);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.PayerAlreadyBound.selector, ledgerId));
        anchorC.bindPayer(ledgerId);
        vm.stopPrank();

        assertEq(anchorC.ledgerOfPayer(alice), ledgerId);
    }

    function test_bindPayer_revert_secondBindToDifferentLedger() public {
        bytes32 first = anchorC.ledgerIdFor(bob, SALT);
        bytes32 second = anchorC.ledgerIdFor(alice, SALT);
        assertTrue(first != second);

        vm.startPrank(alice);
        anchorC.bindPayer(first);
        // The error reports the CURRENT binding, not the rejected one.
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.PayerAlreadyBound.selector, first));
        anchorC.bindPayer(second);
        vm.stopPrank();

        assertEq(anchorC.ledgerOfPayer(alice), first);
    }

    function test_bindPayer_zeroLedgerCheckRunsBeforeAlreadyBound() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);
        vm.startPrank(alice);
        anchorC.bindPayer(ledgerId);
        vm.expectRevert(ReportAnchor.EmptyLedger.selector);
        anchorC.bindPayer(bytes32(0));
        vm.stopPrank();
    }

    /// Only msg.sender is ever bound: there is no payer argument, so a call from A can only ever
    /// change A's entry. Nobody else's binding moves, including the ledger owner's.
    function test_bindPayer_onlyMsgSenderIsBound() public {
        bytes32 bobsLedger = anchorC.ledgerIdFor(bob, SALT);

        vm.prank(alice);
        anchorC.bindPayer(bobsLedger);

        assertEq(anchorC.ledgerOfPayer(alice), bobsLedger);
        assertEq(anchorC.ledgerOfPayer(bob), bytes32(0)); // the ledger owner is not bound
        assertEq(anchorC.ledgerOfPayer(address(this)), bytes32(0));

        // Bob can still bind himself, once, to whatever he wants.
        bytes32 other = keccak256("bob-pays-for-this");
        vm.prank(bob);
        anchorC.bindPayer(other);
        assertEq(anchorC.ledgerOfPayer(bob), other);
        assertEq(anchorC.ledgerOfPayer(alice), bobsLedger);
    }

    function test_bindPayer_ledgerNeedNotExistAndOwnerConsentNotNeeded() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);
        assertEq(anchorC.latestSeq(ledgerId), 0); // bob never anchored anything

        vm.prank(alice);
        anchorC.bindPayer(ledgerId);
        assertEq(anchorC.ledgerOfPayer(alice), ledgerId);

        // An arbitrary id that no owner could ever derive is accepted too.
        vm.prank(bob);
        anchorC.bindPayer(keccak256("not-derived-from-anyone"));
    }

    function test_bindPayer_manyWalletsMayBindToOneLedger() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);
        vm.prank(alice);
        anchorC.bindPayer(ledgerId);
        vm.prank(bob);
        anchorC.bindPayer(ledgerId);
        assertEq(anchorC.ledgerOfPayer(alice), ledgerId);
        assertEq(anchorC.ledgerOfPayer(bob), ledgerId);
    }

    function test_bindPayer_contractWalletCanBind() public {
        PayerWallet wallet = new PayerWallet();
        bytes32 ledgerId = anchorC.ledgerIdFor(bob, SALT);

        // The wallet contract is msg.sender, so the wallet (not its deployer) is bound.
        vm.prank(alice);
        wallet.bind(anchorC, ledgerId);

        assertEq(anchorC.ledgerOfPayer(address(wallet)), ledgerId);
        assertEq(anchorC.ledgerOfPayer(alice), bytes32(0));
        assertEq(anchorC.ledgerOfPayer(address(this)), bytes32(0));

        // And it is just as permanent for a contract wallet.
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.PayerAlreadyBound.selector, ledgerId));
        wallet.bind(anchorC, keccak256("another"));
    }

    function test_bindPayer_doesNotTouchAnchors() public {
        bytes32 ledgerId = anchorC.ledgerIdFor(alice, SALT);
        vm.prank(alice);
        anchorC.anchor(SALT, H1, 1);

        vm.prank(bob);
        anchorC.bindPayer(ledgerId);
        vm.prank(alice);
        anchorC.bindPayer(ledgerId);

        assertEq(anchorC.latestSeq(ledgerId), 1);
        assertEq(anchorC.anchorOf(ledgerId, 1), H1);
        assertEq(anchorC.anchorOf(ledgerId, 2), bytes32(0));

        // Anchoring still continues at seq 2 as if nothing was bound.
        vm.prank(alice);
        anchorC.anchor(SALT, H2, 2);
        assertEq(anchorC.anchorOf(ledgerId, 2), H2);
    }

    function test_anchor_doesNotTouchBindings() public {
        bytes32 bobsLedger = anchorC.ledgerIdFor(bob, SALT);
        vm.prank(alice);
        anchorC.bindPayer(bobsLedger);

        vm.startPrank(alice);
        anchorC.anchor(SALT, H1, 1);
        anchorC.anchor(SALT, H2, 2);
        vm.stopPrank();
        vm.prank(bob);
        anchorC.anchor(SALT, H3, 1);

        assertEq(anchorC.ledgerOfPayer(alice), bobsLedger); // unchanged
        assertEq(anchorC.ledgerOfPayer(bob), bytes32(0)); // owning a ledger is not binding
    }

    function test_rejectsEtherOnBindPayer() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(anchorC).call{value: 1 wei}(
            abi.encodeCall(ReportAnchor.bindPayer, (keccak256("l")))
        );
        assertFalse(ok);
        assertEq(anchorC.ledgerOfPayer(alice), bytes32(0));
        assertEq(address(anchorC).balance, 0);
    }

    function testFuzz_bindPayer(address payer, bytes32 ledgerId, bytes32 otherId) public {
        vm.assume(ledgerId != bytes32(0));
        vm.assume(otherId != bytes32(0));

        vm.expectEmit(true, true, false, true, address(anchorC));
        emit PayerBound(payer, ledgerId);
        vm.prank(payer);
        anchorC.bindPayer(ledgerId);
        assertEq(anchorC.ledgerOfPayer(payer), ledgerId);

        // Any second bind, same id or not, reverts reporting the current binding.
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(ReportAnchor.PayerAlreadyBound.selector, ledgerId));
        anchorC.bindPayer(otherId);
        assertEq(anchorC.ledgerOfPayer(payer), ledgerId);
    }

    /// One payer's bind never changes another payer's entry.
    function testFuzz_bindPayer_isolation(address p1, address p2, bytes32 id1, bytes32 id2) public {
        vm.assume(p1 != p2);
        vm.assume(id1 != bytes32(0) && id2 != bytes32(0));

        vm.prank(p1);
        anchorC.bindPayer(id1);
        assertEq(anchorC.ledgerOfPayer(p2), bytes32(0));

        vm.prank(p2);
        anchorC.bindPayer(id2);
        assertEq(anchorC.ledgerOfPayer(p1), id1);
        assertEq(anchorC.ledgerOfPayer(p2), id2);
    }

    function testFuzz_bindPayer_zeroAlwaysReverts(address payer) public {
        vm.prank(payer);
        vm.expectRevert(ReportAnchor.EmptyLedger.selector);
        anchorC.bindPayer(bytes32(0));
        assertEq(anchorC.ledgerOfPayer(payer), bytes32(0));
    }
}

/// @dev Minimal contract wallet: it is the `msg.sender` that ReportAnchor sees.
contract PayerWallet {
    function bind(ReportAnchor target, bytes32 ledgerId) external {
        target.bindPayer(ledgerId);
    }
}
