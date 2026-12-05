// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IJarReleaser} from "./IJarReleaser.sol";

/// @notice The four ERC-20 calls the guard needs.
interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @title GuardedRelease
/// @notice Releases a Uniswap Token Jar for a searcher, and reverts the whole transaction unless
/// the searcher receives at least `minOut` of every basket asset. A plain TJAR release on an empty
/// or drained jar still charges the threshold; through this guard the searcher keeps its payment.
/// @dev Holds nothing between calls: every token it touches arrives and leaves in the same call.
contract GuardedRelease {
    /// @notice The jar paid less than the searcher priced for this asset.
    error BelowMinOut(address asset, uint256 received, uint256 minOut);
    /// @notice `assets` and `minOut` must be the same length.
    error LengthMismatch();
    /// @notice A token returned false instead of moving funds.
    error TransferFailed(address token);

    /// @notice Emitted after a guarded release delivers the basket to the searcher.
    event GuardedReleased(address indexed searcher, address indexed releaser, uint256 nonce, uint256 cost);

    /// @param releaser The jar's ExchangeReleaser.
    /// @param nonce The releaser nonce the searcher priced against; a stale nonce reverts in TJAR.
    /// @param assets Basket tokens to take from the jar.
    /// @param minOut Least amount of each asset the searcher accepts, same order as `assets`.
    /// @param maxFee Most protocol fee the searcher accepts, passed through to TJAR.
    function release(
        address releaser,
        uint256 nonce,
        address[] calldata assets,
        uint256[] calldata minOut,
        uint256 maxFee
    ) external {
        if (assets.length != minOut.length) revert LengthMismatch();

        IJarReleaser jar = IJarReleaser(releaser);
        (uint256 cost,) = jar.releaseCost();
        IERC20 payToken = IERC20(jar.resource());

        // Snapshot balances first, so only what this release delivers counts. Tokens sent to the guard by anyone
        // else (a donation meant to fake a full jar) never satisfy minOut and never leave with the caller.
        uint256[] memory before = new uint256[](assets.length);
        for (uint256 i = 0; i < assets.length; i++) {
            before[i] = IERC20(assets[i]).balanceOf(address(this));
        }

        // Take the threshold plus fee from the searcher, and let the releaser collect exactly that from us.
        _ok(address(payToken), payToken.transferFrom(msg.sender, address(this), cost));
        _ok(address(payToken), payToken.approve(releaser, cost));

        // The jar's tokens come here first. A raced or re-priced jar reverts on the nonce.
        jar.release(nonce, assets, address(this), maxFee);

        // Any shortfall reverts everything above, so the searcher's payment comes back too.
        for (uint256 i = 0; i < assets.length; i++) {
            IERC20 token = IERC20(assets[i]);
            uint256 got = token.balanceOf(address(this)) - before[i];
            if (got < minOut[i]) revert BelowMinOut(assets[i], got, minOut[i]);
            if (got > 0) _ok(assets[i], token.transfer(msg.sender, got));
        }

        emit GuardedReleased(msg.sender, releaser, nonce, cost);
    }

    function _ok(address token, bool success) private pure {
        if (!success) revert TransferFailed(token);
    }
}
