// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice The parts of a Uniswap Token Jar releaser that Jar Runners calls.
/// Written for this repo from the public ABI; assets are plain token addresses
/// (address(0) is the native coin), which is how the releaser's Currency type is encoded.
interface IJarReleaser {
    function nonce() external view returns (uint256);
    function threshold() external view returns (uint256);
    function resource() external view returns (address);
    function releaseCost() external view returns (uint256 total, uint256 fee);
    function release(uint256 nonce, address[] calldata assets, address recipient, uint256 maxFee) external;
}
