// SPDX-License-Identifier: AGPL-3.0-only
// AGPL because this test deploys Uniswap's unmodified TJAR contracts (lib/tjar) to test against.
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";
import {Factory} from "tjar/Factory.sol";
import {FeeController} from "tjar/FeeController.sol";
import {GuardedRelease} from "../src/GuardedRelease.sol";
import {INonce} from "tjar/interfaces/base/INonce.sol";

contract TestToken is ERC20 {
    constructor(string memory n) ERC20(n, n, 18) {}
    function mint(address to, uint256 amt) external { _mint(to, amt); }
}

/// Spec for GuardedRelease: a searcher releases a jar through the guard, naming the nonce it
/// priced and the minimum basket it must receive. If the jar was emptied, re-priced or raced
/// first, the whole transaction reverts and the searcher keeps its resource tokens.
contract GuardedReleaseTest is Test {
    TestToken usdc;   // the resource
    TestToken wbtc;   // basket asset A
    TestToken uni;    // basket asset B
    address jar;
    address releaser;
    GuardedRelease guard;
    address searcher = address(0xBEEF);
    address treasury = address(0xFEE);
    uint256 constant THRESHOLD = 100e18;

    function setUp() public {
        usdc = new TestToken("tUSDC");
        wbtc = new TestToken("tWBTC");
        uni = new TestToken("tUNI");
        FeeController fc = new FeeController(address(this));
        Factory factory = new Factory(address(fc));
        (jar, releaser) = factory.deploy(address(usdc), treasury, THRESHOLD, address(this), address(this), bytes32(0));
        guard = new GuardedRelease();
        usdc.mint(searcher, 1_000e18);
        vm.prank(searcher);
        usdc.approve(address(guard), type(uint256).max);
    }

    function _assets() internal view returns (address[] memory a) {
        a = new address[](2);
        a[0] = address(wbtc);
        a[1] = address(uni);
    }

    function _minOut(uint256 w, uint256 u) internal pure returns (uint256[] memory m) {
        m = new uint256[](2);
        m[0] = w;
        m[1] = u;
    }

    function test_release_pays_threshold_and_delivers_basket() public {
        wbtc.mint(jar, 5e18);
        uni.mint(jar, 7e18);
        vm.prank(searcher);
        guard.release(releaser, 0, _assets(), _minOut(5e18, 7e18), 0);
        assertEq(wbtc.balanceOf(searcher), 5e18);
        assertEq(uni.balanceOf(searcher), 7e18);
        assertEq(usdc.balanceOf(treasury), THRESHOLD);
        assertEq(usdc.balanceOf(searcher), 1_000e18 - THRESHOLD);
        assertEq(usdc.balanceOf(address(guard)), 0);
    }

    function test_empty_jar_reverts_and_searcher_keeps_resource() public {
        vm.prank(searcher);
        vm.expectRevert(abi.encodeWithSelector(GuardedRelease.BelowMinOut.selector, address(wbtc), 0, 1));
        guard.release(releaser, 0, _assets(), _minOut(1, 1), 0);
        assertEq(usdc.balanceOf(searcher), 1_000e18);
    }

    function test_basket_below_min_reverts() public {
        wbtc.mint(jar, 1e18);
        uni.mint(jar, 7e18);
        vm.prank(searcher);
        vm.expectRevert(abi.encodeWithSelector(GuardedRelease.BelowMinOut.selector, address(wbtc), 1e18, 5e18));
        guard.release(releaser, 0, _assets(), _minOut(5e18, 7e18), 0);
        assertEq(usdc.balanceOf(searcher), 1_000e18);
    }

    function test_race_loser_reverts_on_stale_nonce() public {
        wbtc.mint(jar, 5e18);
        vm.prank(searcher);
        guard.release(releaser, 0, _assets(), _minOut(5e18, 0), 0);
        wbtc.mint(jar, 5e18);
        vm.prank(searcher);
        vm.expectRevert(INonce.InvalidNonce.selector);
        guard.release(releaser, 0, _assets(), _minOut(5e18, 0), 0); // nonce 0 already used
    }

    function test_repriced_jar_reverts_on_stale_nonce() public {
        wbtc.mint(jar, 5e18);
        (bool ok,) = releaser.call(abi.encodeWithSignature(
            "setConfig(address,address,uint256,uint256)", address(usdc), treasury, THRESHOLD * 2, 20));
        assertTrue(ok);
        vm.prank(searcher);
        vm.expectRevert(INonce.InvalidNonce.selector);
        guard.release(releaser, 0, _assets(), _minOut(5e18, 0), 0);
    }

    function test_mismatched_lengths_revert() public {
        vm.prank(searcher);
        vm.expectRevert(GuardedRelease.LengthMismatch.selector);
        guard.release(releaser, 0, _assets(), new uint256[](1), 0);
    }

    function test_donated_tokens_cannot_fake_a_full_jar() public {
        // An attacker pre-loads the guard so a balance-only check would pass on an empty jar.
        wbtc.mint(address(guard), 5e18);
        vm.prank(searcher);
        vm.expectRevert(abi.encodeWithSelector(GuardedRelease.BelowMinOut.selector, address(wbtc), 0, 5e18));
        guard.release(releaser, 0, _assets(), _minOut(5e18, 0), 0);
        assertEq(usdc.balanceOf(searcher), 1_000e18);
    }

    function test_searcher_gets_only_what_the_jar_delivered() public {
        wbtc.mint(address(guard), 3e18); // stray tokens already sitting in the guard
        wbtc.mint(jar, 5e18);
        vm.prank(searcher);
        guard.release(releaser, 0, _assets(), _minOut(5e18, 0), 0);
        assertEq(wbtc.balanceOf(searcher), 5e18);
        assertEq(wbtc.balanceOf(address(guard)), 3e18);
    }
}
