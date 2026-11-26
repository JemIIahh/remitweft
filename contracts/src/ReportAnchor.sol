// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title ReportAnchor
/// @author RemitWeft
/// @notice Append-only registry of report commitments. A treasury anchors the keccak256 hash of a
///         canonical RemitWeft report so any third party can later check that a disclosed report
///         is the one that was committed, and whether a newer one supersedes it.
/// @dev Normative spec: docs/SPEC.md section 7. Design constraints, all deliberate:
///      - No owner, admin, upgrade path, pause switch or selfdestruct.
///      - No payable function, receive or fallback: the contract can never hold or move value.
///      - No token handling and no external calls of any kind.
///      - A ledger is identified by `keccak256(abi.encode(owner, salt))`, derived from `msg.sender`
///        inside `anchor`. Because the sender is part of the preimage, no other address can write
///        to someone else's ledger; reusing a salt from a different address reaches a different one.
///      - Anchors are never overwritten or deleted. A later anchor supersedes an earlier one by
///        sequence number, and every earlier anchor stays readable.
///      Compiled with `evm_version = paris` (no PUSH0) because QIE's hardfork support is unknown.
contract ReportAnchor {
    /// @notice Identifies this anchoring scheme; part of the public interface for verifiers.
    string public constant VERSION = "remitweft.anchor/v1";

    /// @dev Latest sequence number written per ledger; 0 means the ledger has no anchors yet.
    mapping(bytes32 ledgerId => uint64 seq) private _latestSeq;

    /// @dev Report hash stored per ledger and sequence number; zero means "no anchor".
    mapping(bytes32 ledgerId => mapping(uint64 seq => bytes32 reportHash)) private _anchors;

    /// @notice Thrown when `expectedSeq` is not exactly the next sequence number of the ledger.
    /// @dev Covers both gaps (`got` too high) and replays or stale writers (`got` too low).
    /// @param expected The sequence number the ledger would accept next (latest plus one).
    /// @param got The sequence number the caller supplied.
    error SeqMismatch(uint64 expected, uint64 got);

    /// @notice Thrown when the supplied report hash is the zero value.
    /// @dev Zero is reserved to mean "no anchor" in `anchorOf`, so it can never be stored.
    error EmptyHash();

    /// @notice Emitted once for every successful `anchor` call.
    /// @param ledgerId The ledger written to, `keccak256(abi.encode(owner, ledgerSalt))`.
    /// @param seq The sequence number assigned to this anchor (first anchor is 1).
    /// @param reportHash The committed report hash.
    /// @param owner The address that derived `ledgerId`, i.e. the caller of `anchor`.
    event Anchored(
        bytes32 indexed ledgerId, uint64 indexed seq, bytes32 reportHash, address indexed owner
    );

    /// @notice Append a report hash to the caller's ledger identified by `ledgerSalt`.
    /// @dev The ledger is `ledgerIdFor(msg.sender, ledgerSalt)`; it is created implicitly by the
    ///      first anchor. Checks run in this order: `EmptyHash`, then `SeqMismatch`.
    ///      The sequence counter is a `uint64`; overflowing it would take 2^64 anchors, and the
    ///      checked arithmetic of Solidity 0.8 would revert rather than wrap.
    /// @param ledgerSalt Caller-chosen salt that separates this ledger from the caller's others.
    /// @param reportHash keccak256 of the canonical report JSON; must not be zero.
    /// @param expectedSeq The sequence number the caller believes is next; must equal
    ///        `latestSeq(ledgerId) + 1`. It rejects gaps, replays and stale writers.
    function anchor(bytes32 ledgerSalt, bytes32 reportHash, uint64 expectedSeq) external {
        if (reportHash == bytes32(0)) revert EmptyHash();

        bytes32 ledgerId = ledgerIdFor(msg.sender, ledgerSalt);
        uint64 next = _latestSeq[ledgerId] + 1;
        if (expectedSeq != next) revert SeqMismatch(next, expectedSeq);

        _latestSeq[ledgerId] = next;
        _anchors[ledgerId][next] = reportHash;

        emit Anchored(ledgerId, next, reportHash, msg.sender);
    }

    /// @notice Read the report hash stored at a given sequence number of a ledger.
    /// @param ledgerId The ledger to read, as returned by `ledgerIdFor`.
    /// @param seq The sequence number to read (first anchor is 1).
    /// @return The stored report hash, or `bytes32(0)` if there is no such anchor.
    function anchorOf(bytes32 ledgerId, uint64 seq) external view returns (bytes32) {
        return _anchors[ledgerId][seq];
    }

    /// @notice Read the most recent sequence number written to a ledger.
    /// @param ledgerId The ledger to read, as returned by `ledgerIdFor`.
    /// @return The latest sequence number, or 0 if the ledger has no anchors.
    function latestSeq(bytes32 ledgerId) external view returns (uint64) {
        return _latestSeq[ledgerId];
    }

    /// @notice Derive the ledger id for an owner and salt.
    /// @dev Must stay byte-identical to `ledgerIdOf` in packages/core/src/hash.ts:
    ///      `keccak256(abi.encode(address owner, bytes32 salt))`.
    /// @param owner The address that is allowed to write to the ledger.
    /// @param salt The salt the owner passes as `ledgerSalt` to `anchor`.
    /// @return The ledger id.
    function ledgerIdFor(address owner, bytes32 salt) public pure returns (bytes32) {
        // Plain abi.encode on purpose: readability over the few gas an assembly hash would save.
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encode(owner, salt));
    }
}
