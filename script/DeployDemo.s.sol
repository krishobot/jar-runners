// SPDX-License-Identifier: AGPL-3.0-only
// AGPL because this script deploys Uniswap's unmodified TJAR contracts from lib/tjar.
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";
import {Factory} from "tjar/Factory.sol";
import {FeeController} from "tjar/FeeController.sol";
import {GuardedRelease} from "../src/GuardedRelease.sol";

/// @notice A test token anyone can mint, for the demo economy only.
contract DemoToken is ERC20 {
    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_, decimals_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Deploys the demo economy: a resource token, three basket tokens, the TJAR fee
/// controller and factory, two jars with different thresholds, and the GuardedRelease contract.
/// Run: forge script script/DeployDemo.s.sol --rpc-url <rpc> --broadcast --private-key <key>
contract DeployDemo is Script {
    DemoToken usdc;
    DemoToken wbtc;
    DemoToken uni;
    DemoToken link;
    Factory factory;
    GuardedRelease guard;
    address jar1;
    address rel1;
    address jar2;
    address rel2;

    function run() external {
        address me = msg.sender;
        vm.startBroadcast();

        usdc = new DemoToken("Jar Runners test USDC", "jrUSDC", 6);
        wbtc = new DemoToken("Jar Runners test WBTC", "jrWBTC", 8);
        uni = new DemoToken("Jar Runners test UNI", "jrUNI", 18);
        link = new DemoToken("Jar Runners test LINK", "jrLINK", 18);

        FeeController fees = new FeeController(me);
        factory = new Factory(address(fees));

        // Jar 1: cheap and fast. Jar 2: pricier, fills slower. The operator agent owns both configs.
        (jar1, rel1) = factory.deploy(address(usdc), me, 50e6, me, me, keccak256("jar-1"));
        (jar2, rel2) = factory.deploy(address(usdc), me, 200e6, me, me, keccak256("jar-2"));

        guard = new GuardedRelease();

        // Seed: fees already in the jars, and resource for the searchers to spend.
        wbtc.mint(jar1, 0.002e8);
        uni.mint(jar1, 12e18);
        link.mint(jar2, 40e18);
        usdc.mint(me, 10_000e6);

        vm.stopBroadcast();
        _print(address(fees));
    }

    function _print(address fees) internal view {
        console.log("resource jrUSDC", address(usdc));
        console.log("basket jrWBTC  ", address(wbtc));
        console.log("basket jrUNI   ", address(uni));
        console.log("basket jrLINK  ", address(link));
        console.log("feeController  ", address(fees));
        console.log("factory        ", address(factory));
        console.log("jar1           ", jar1);
        console.log("releaser1      ", rel1);
        console.log("jar2           ", jar2);
        console.log("releaser2      ", rel2);
        console.log("guard          ", address(guard));
    }
}
