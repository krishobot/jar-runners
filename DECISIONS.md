# Decisions

- 4 Dec 2026: project chosen (Jar Runners). TJAR is used unmodified as a submodule because of its AGPL licence.
- 4 Dec 2026: releasing an empty jar does not revert in TJAR (the caller pays the threshold and gets nothing),
  so searchers release through `GuardedRelease`, which checks what arrived.
- 4 Dec 2026 (Gate 2): TJAR deploys and works on Hedera testnet (chain 296) unmodified, including its EIP-1153
  transient-storage reentrancy lock. First guarded release succeeded (tx 0x5f15ef74…); a late release at the same
  nonce reverted with InvalidNonce. Hedera stays a partner pick. Addresses in deployments/hedera-testnet.json.
- 4 Dec 2026 (Gate 1): the same deploy on Ethereum Sepolia gives identical addresses (same deployer, same nonces).
  First guarded release tx 0x9d8ea2ee…; a late release at nonce 0 reverts with InvalidNonce. Addresses in
  deployments/sepolia.json.
