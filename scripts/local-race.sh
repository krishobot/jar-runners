#!/usr/bin/env bash
# Local demo: start a throwaway chain, deploy the demo economy, run one race.
# Uses anvil's public test key; nothing here touches a real network.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
R=http://127.0.0.1:8545
K=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
cast block-number -r $R >/dev/null 2>&1 || { anvil --silent >/dev/null 2>&1 & sleep 2; }
OUT=$(forge script script/DeployDemo.s.sol --tc DeployDemo -r $R --broadcast --private-key $K 2>&1)
addr() { echo "$OUT" | grep -E "^ *$1 " | awk '{print $NF}'; }
USDC=$(addr "resource jrUSDC"); WBTC=$(addr "basket jrWBTC"); UNI=$(addr "basket jrUNI")
REL=$(addr releaser1); G=$(addr guard); ME=$(cast wallet address --private-key $K)
echo "jar1 costs $(cast call $REL 'releaseCost()(uint256,uint256)' -r $R | head -1) jrUSDC units, nonce $(cast call $REL 'nonce()(uint256)' -r $R)"
cast send $USDC 'approve(address,uint256)' $G 1000000000000 --private-key $K -r $R >/dev/null
echo "Searcher A releases jar1 at nonce 0:"
cast send $G 'release(address,uint256,address[],uint256[],uint256)' $REL 0 "[$WBTC,$UNI]" "[200000,12000000000000000000]" 0 --private-key $K -r $R | grep -E "^status"
echo "Searcher B tries the same nonce a moment later:"
cast send $G 'release(address,uint256,address[],uint256[],uint256)' $REL 0 "[$WBTC,$UNI]" "[1,1]" 0 --private-key $K -r $R 2>&1 | grep -oE "custom error 0x[0-9a-f]+" | head -1 | sed 's/$/ (InvalidNonce: lost the race, paid nothing)/'
