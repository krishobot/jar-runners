// SPDX-License-Identifier: AGPL-3.0-only
// AGPL because this test deploys Uniswap's unmodified TJAR contracts (lib/tjar) to test against.
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";
import {Factory} from "tjar/Factory.sol";
import {FeeController} from "tjar/FeeController.sol";
import {JarDirectoryRegistrar, IEnsUserRegistry, IJarFactoryView} from "../src/JarDirectoryRegistrar.sol";

contract Tok is ERC20 {
    constructor() ERC20("t", "t", 6) {}
}

/// Stands in for an ENSv2 UserRegistry: records calls and rejects a taken label, like the real one.
contract MockUserRegistry is IEnsUserRegistry {
    mapping(bytes32 => bool) public taken;
    string public lastLabel;
    address public lastOwner;
    address public lastResolver;
    uint256 public lastRoles;

    function register(string calldata label, address owner, address, address resolver, uint256 roleBitmap, uint64)
        external
        returns (uint256)
    {
        bytes32 h = keccak256(bytes(label));
        require(!taken[h], "taken");
        taken[h] = true;
        (lastLabel, lastOwner, lastResolver, lastRoles) = (label, owner, resolver, roleBitmap);
        return uint256(h);
    }
}

/// A look-alike jar that is NOT from the factory.
contract FakeJar {
    address public releaser;
    constructor(address r) { releaser = r; }
}

contract JarDirectoryRegistrarTest is Test {
    Factory factory;
    MockUserRegistry registry;
    JarDirectoryRegistrar registrar;
    address jarOwner = address(0xA11CE);
    address resolver = address(0x7E50);
    bytes32 salt = keccak256("jar-1");

    function setUp() public {
        Tok usdc = new Tok();
        FeeController fc = new FeeController(address(this));
        factory = new Factory(address(fc));
        registry = new MockUserRegistry();
        registrar = new JarDirectoryRegistrar(registry, IJarFactoryView(address(factory)));
        vm.prank(jarOwner);
        factory.deploy(address(usdc), jarOwner, 50e6, jarOwner, jarOwner, salt);
    }

    function test_owner_lists_a_real_jar() public {
        vm.prank(jarOwner);
        registrar.listJar("jar1", jarOwner, salt, resolver);
        assertEq(registry.lastLabel(), "jar1");
        assertEq(registry.lastOwner(), jarOwner);
        assertEq(registry.lastResolver(), resolver);
        assertEq(registry.lastRoles(), registrar.OWNER_ROLES());
    }

    function test_stranger_cannot_list_someone_elses_jar() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(JarDirectoryRegistrar.NotJarOwner.selector, address(0xBAD), jarOwner));
        registrar.listJar("jar1", jarOwner, salt, resolver);
    }

    function test_unknown_salt_is_not_a_factory_jar() public {
        address predicted = factory.predictJar(jarOwner, keccak256("never-deployed"));
        vm.prank(jarOwner);
        vm.expectRevert(abi.encodeWithSelector(JarDirectoryRegistrar.NotAFactoryJar.selector, predicted));
        registrar.listJar("jar9", jarOwner, keccak256("never-deployed"), resolver);
    }

    function test_label_cannot_be_taken_twice() public {
        vm.startPrank(jarOwner);
        registrar.listJar("jar1", jarOwner, salt, resolver);
        vm.expectRevert(bytes("taken"));
        registrar.listJar("jar1", jarOwner, salt, resolver);
        vm.stopPrank();
    }

    function test_emits_jar_listed_with_proof_inputs() public {
        address jar = factory.predictJar(jarOwner, salt);
        vm.expectEmit(false, false, true, false);
        emit JarDirectoryRegistrar.JarListed("jar1", 0, jar, address(0), jarOwner, jarOwner, salt);
        vm.prank(jarOwner);
        registrar.listJar("jar1", jarOwner, salt, resolver);
    }
}
