// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice The ENSv2 UserRegistry call this registrar makes (it holds ROLE_REGISTRAR there).
interface IEnsUserRegistry {
    function register(
        string calldata label,
        address owner,
        address registry,
        address resolver,
        uint256 roleBitmap,
        uint64 expires
    ) external returns (uint256 tokenId);
}

/// @notice Read-only views of Uniswap's TJAR contracts that prove a jar is genuine.
interface IJarFactoryView {
    function predictJar(address deployer, bytes32 salt) external view returns (address);
}

interface ITokenJarView {
    function releaser() external view returns (address);
}

interface IJarReleaserView {
    function TOKEN_JAR() external view returns (address);
    function owner() external view returns (address);
}

/// @title JarDirectoryRegistrar
/// @notice Lists Uniswap Token Jars under one ENS name (e.g. `jar1.jarrunners.eth`). A name is handed out only
/// for a jar that the configured TJAR factory really deployed, only to that jar's owner, and only once per label.
/// Searchers discover jars from the registry's LabelRegistered events and read each jar's records by resolution,
/// so no jar address is hard-coded anywhere.
contract JarDirectoryRegistrar {
    // ENSv2 role bits the jar owner gets on its own name: renew, set resolver (and the admin bits for both).
    uint256 internal constant ROLE_RENEW = 1 << 16;
    uint256 internal constant ROLE_SET_RESOLVER = 1 << 24;
    uint256 public constant OWNER_ROLES = ROLE_RENEW | ROLE_SET_RESOLVER;
    uint64 public constant TERM = 365 days;

    IEnsUserRegistry public immutable REGISTRY;
    IJarFactoryView public immutable FACTORY;

    /// @notice A jar got its name. `deployer` and `salt` let anyone re-check it against the factory.
    event JarListed(
        string label, uint256 indexed tokenId, address indexed jar, address releaser, address indexed owner,
        address deployer, bytes32 salt
    );

    error NotAFactoryJar(address predicted);
    error ReleaserMismatch(address jar, address releaser);
    error NotJarOwner(address caller, address owner);

    constructor(IEnsUserRegistry registry, IJarFactoryView factory) {
        REGISTRY = registry;
        FACTORY = factory;
    }

    /// @param label The name to take under the parent, e.g. "jar1".
    /// @param jarDeployer The address that called Factory.deploy for this jar.
    /// @param salt The salt it passed to Factory.deploy.
    /// @param resolver The ENS resolver that will hold this jar's records.
    function listJar(string calldata label, address jarDeployer, bytes32 salt, address resolver)
        external
        returns (uint256 tokenId)
    {
        address jar = FACTORY.predictJar(jarDeployer, salt);
        if (jar.code.length == 0) revert NotAFactoryJar(jar);

        address releaser = ITokenJarView(jar).releaser();
        if (releaser.code.length == 0 || IJarReleaserView(releaser).TOKEN_JAR() != jar) {
            revert ReleaserMismatch(jar, releaser);
        }

        address owner = IJarReleaserView(releaser).owner();
        if (msg.sender != owner) revert NotJarOwner(msg.sender, owner);

        // The registry reverts if the label is already taken.
        tokenId = REGISTRY.register(label, owner, address(0), resolver, OWNER_ROLES, uint64(block.timestamp) + TERM);
        emit JarListed(label, tokenId, jar, releaser, owner, jarDeployer, salt);
    }
}
