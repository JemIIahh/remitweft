// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title MockQUSDC
/// @notice LOCAL REHEARSAL ONLY. NEVER DEPLOY THIS TO ANY REAL NETWORK.
/// @dev A minimal standard ERC-20 with 6 decimals, standing in for QIE's QUSDC on a local anvil node
///      (`scripts/rehearsal/run.sh` copies its runtime bytecode to the pinned QUSDC address with
///      `anvil_setCode`, so the chain reader's address pin is satisfied without any real funds).
///      `mint` is deliberately open to everyone: it exists so the rehearsal can fund the treasury
///      account. The real QUSDC has no such function.
///      Like the real token, `transfer` ignores calldata beyond its two arguments, which is what
///      lets the 88-byte `RWFT` reference form (`docs/SPEC.md` section 3) execute.
contract MockQUSDC {
    /// @notice Token name (lower-case getter: the ERC-20 interface requires it).
    // forge-lint: disable-next-line(screaming-snake-case-const)
    string public constant name = "QUSDC";
    /// @notice Token symbol.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    string public constant symbol = "QUSDC";
    /// @notice Decimals; 1 QUSDC = 1_000_000 base units.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    uint8 public constant decimals = 6;

    /// @notice Total minted supply.
    uint256 public totalSupply;
    /// @notice Balance of each holder.
    mapping(address holder => uint256 amount) public balanceOf;
    /// @notice Spending allowance of each spender over each owner's tokens.
    mapping(address owner => mapping(address spender => uint256 amount)) public allowance;

    /// @notice Standard ERC-20 transfer event.
    event Transfer(address indexed from, address indexed to, uint256 value);
    /// @notice Standard ERC-20 approval event.
    event Approval(address indexed owner, address indexed spender, uint256 value);

    /// @notice Create `amount` base units for `to`. OPEN TO EVERYONE: local rehearsal only.
    /// @param to Recipient of the new tokens.
    /// @param amount Amount in base units.
    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    /// @notice Move `amount` of the caller's tokens to `to`.
    /// @param to Recipient.
    /// @param amount Amount in base units.
    /// @return Always true; reverts on insufficient balance.
    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    /// @notice Let `spender` move up to `amount` of the caller's tokens.
    /// @param spender The approved spender.
    /// @param amount Allowance in base units.
    /// @return Always true.
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    /// @notice Move `amount` from `from` to `to` using the caller's allowance.
    /// @param from Token owner.
    /// @param to Recipient.
    /// @param amount Amount in base units.
    /// @return Always true; reverts on insufficient balance or allowance.
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
