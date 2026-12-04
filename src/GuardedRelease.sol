// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IJarReleaser} from "./IJarReleaser.sol";

/// @title GuardedRelease
/// @notice Releases a Uniswap Token Jar for a searcher, and reverts the whole transaction unless
/// the searcher receives at least `minOut` of every basket asset.
/// TODO(founder): implement. The spec is test/GuardedRelease.t.sol.
contract GuardedRelease {
    error NotImplemented();
    /// @notice The jar paid less than the searcher priced for this asset.
    error BelowMinOut(address asset, uint256 received, uint256 minOut);
    /// @notice `assets` and `minOut` must be the same length.
    error LengthMismatch();

    function release(
        address releaser,
        uint256 nonce,
        address[] calldata assets,
        uint256[] calldata minOut,
        uint256 maxFee
    ) external {
        releaser; nonce; assets; minOut; maxFee;
        revert NotImplemented();
    }
}
