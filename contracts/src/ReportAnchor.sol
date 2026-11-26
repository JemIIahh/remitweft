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
///      - A paying wallet can bind itself to exactly one ledger, once and forever (`bindPayer`).
///        Only the wallet itself can write its binding; see `bindPayer` for why that matters.
///      Storage layout is append-only for tooling that reads it by slot: slot 0 `_latestSeq`,
///      slot 1 `_anchors`, slot 2 `_ledgerOfPayer`.
///      Compiled with `evm_version = paris` (no PUSH0) because QIE's hardfork support is unknown.
contract ReportAnchor {
    /// @notice Identifies this anchoring scheme; part of the public interface for verifiers.
    string public constant VERSION = "remitweft.anchor/v1";

    /// @dev Latest sequence number written per ledger; 0 means the ledger has no anchors yet.
    mapping(bytes32 ledgerId => uint64 seq) private _latestSeq;

    /// @dev Report hash stored per ledger and sequence number; zero means "no anchor".
    mapping(bytes32 ledgerId => mapping(uint64 seq => bytes32 reportHash)) private _anchors;

    /// @dev Ledger each paying wallet has bound itself to; zero means "unbound".
    mapping(address payer => bytes32 ledgerId) private _ledgerOfPayer;

    /// @notice Thrown when `expectedSeq` is not exactly the next sequence number of the ledger.
    /// @dev Covers both gaps (`got` too high) and replays or stale writers (`got` too low).
    /// @param expected The sequence number the ledger would accept next (latest plus one).
    /// @param got The sequence number the caller supplied.
    error SeqMismatch(uint64 expected, uint64 got);

    /// @notice Thrown when the supplied report hash is the zero value.
    /// @dev Zero is reserved to mean "no anchor" in `anchorOf`, so it can never be stored.
    error EmptyHash();

    /// @notice Thrown when `bindPayer` is called with the zero ledger id.
    /// @dev Zero is reserved to mean "unbound" in `ledgerOfPayer`, so it can never be stored.
    error EmptyLedger();

    /// @notice Thrown when the calling wallet is already bound to a ledger.
    /// @dev Applies whether the new ledger id equals the current one or not: bindings are permanent.
    /// @param current The ledger the caller is already bound to.
    error PayerAlreadyBound(bytes32 current);

    /// @notice Emitted once for every successful `anchor` call.
    /// @param ledgerId The ledger written to, `keccak256(abi.encode(owner, ledgerSalt))`.
    /// @param seq The sequence number assigned to this anchor (first anchor is 1).
    /// @param reportHash The committed report hash.
    /// @param owner The address that derived `ledgerId`, i.e. the caller of `anchor`.
    event Anchored(
        bytes32 indexed ledgerId, uint64 indexed seq, bytes32 reportHash, address indexed owner
    );

    /// @notice Emitted once when a paying wallet binds itself to a ledger.
    /// @param payer The wallet that bound itself (always the caller of `bindPayer`).
    /// @param ledgerId The ledger it is now bound to, permanently.
    event PayerBound(address indexed payer, bytes32 indexed ledgerId);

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

    /// @notice Bind the calling wallet, permanently and exclusively, to one ledger.
    /// @dev Only `msg.sender` is ever bound: there is no payer parameter, no unbind, no rebind, no
    ///      admin, and the ledger owner's consent is not needed or checked. The ledger does not
    ///      need to exist yet, so a wallet should bind BEFORE its ledger's first report is
    ///      anchored. Contract wallets work too, because the wallet itself makes the call.
    ///
    ///      Why it exists. `ledger.payers` inside a report is self-declared by the treasury, so on
    ///      its own it proves nothing about whose money moved. Two attacks follow from that:
    ///      (a) a treasury lists another customer's wallet in `ledger.payers` and then claims that
    ///          customer's payment to the same supplier as settlement of its own invoice;
    ///      (b) one transfer is counted in two ledgers of the same owner (same owner, different
    ///          salts, both listing the same payer wallet).
    ///      A verifier that requires `ledgerOfPayer(wallet) == ledgerId` for every listed wallet
    ///      closes both, because the binding is written only by the paying wallet itself and
    ///      exists once. Binding a wallet to someone else's ledger gives that ledger nothing unless
    ///      its report also lists the wallet.
    ///
    ///      Deliberate v1 limit: one paying wallet belongs to exactly one ledger, forever. A wallet
    ///      that pays for several entities needs one wallet per ledger, and a wallet bound to a
    ///      wrong ledger id stays bound to it, so use a fresh wallet to correct a mistake.
    ///
    ///      Checks run in this order: `EmptyLedger`, then `PayerAlreadyBound`.
    /// @param ledgerId The ledger to bind to, as returned by `ledgerIdFor`; must not be zero.
    function bindPayer(bytes32 ledgerId) external {
        if (ledgerId == bytes32(0)) revert EmptyLedger();

        bytes32 current = _ledgerOfPayer[msg.sender];
        if (current != bytes32(0)) revert PayerAlreadyBound(current);

        _ledgerOfPayer[msg.sender] = ledgerId;

        emit PayerBound(msg.sender, ledgerId);
    }

    /// @notice Read the ledger a paying wallet has bound itself to.
    /// @param payer The paying wallet to look up.
    /// @return The bound ledger id, or `bytes32(0)` if the wallet is unbound.
    function ledgerOfPayer(address payer) external view returns (bytes32) {
        return _ledgerOfPayer[payer];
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
