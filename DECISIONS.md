# Decisions

- 4 Dec 2026: project chosen (Jar Runners). TJAR is used unmodified as a submodule because of its AGPL licence.
- 4 Dec 2026: releasing an empty jar does not revert in TJAR (the caller pays the threshold and gets nothing),
  so searchers release through `GuardedRelease`, which checks what arrived.
- 4 Dec 2026 (Gate 2): TJAR deploys and works on Hedera testnet (chain 296) unmodified, including its EIP-1153
  transient-storage reentrancy lock. First guarded release succeeded (tx 0x5f15ef74…); a late release at the same
  nonce reverted with InvalidNonce. Hedera stays a partner pick. Addresses in deployments/hedera-testnet.json.
