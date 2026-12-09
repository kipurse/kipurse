// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import {KipurseOwnerOpsAccountV1, KipurseOwnerOpsFactoryV1} from "./KipurseOwnerOpsAccountV1.sol";
import {KipurseOwnerRelayV1} from "./KipurseOwnerRelayV1.sol";

/// Grok Bot t1520-r4 (from Claude's #99 idea), reviewed and placed by Claude (handbook §6#226). NOT deployed, NOT externally audited.
/// One-shot deployer: its constructor creates the three V5.6 contracts in one atomic transaction. A contract's CREATE addresses depend only on
/// (its own address, its nonce) and a contract's nonce starts at 1, so impl = CREATE(this,1), factory = CREATE(this,2), relay = CREATE(this,3); the relay
/// address (which the ops implementation needs as an immutable) is computed first. The Deployer itself is deployed with CREATE2 through the public
/// deployer 0x4e59 (like V5.3-V5.5), so the owner's Base Account signs ONE call. No owner, no functions, holds nothing: after the constructor it is inert.
/// Anyone redeploying the same init code gets the same contracts at the same addresses (same bytecode and arguments), so there is nothing to front-run.
struct P { address entryPoint; address paymaster; address paymaster2; address usdc; bytes32 usdcDomain; uint256 maxGasPerOp; uint256 dailyN; uint256 keep;
           address submitter; address spm; address trust; address adapter; }
contract KipurseV56Deployer {
    address public immutable IMPL; address public immutable FACTORY; address public immutable RELAY;
    constructor(P memory p) {
        address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xd6), bytes1(0x94), address(this), bytes1(0x03))))));
        address impl = address(new KipurseOwnerOpsAccountV1(p.entryPoint, p.paymaster, p.paymaster2, p.usdc, p.usdcDomain, predicted, p.maxGasPerOp, p.dailyN, p.keep));
        address factory = address(new KipurseOwnerOpsFactoryV1(impl, p.submitter));
        address relay = address(new KipurseOwnerRelayV1(p.usdc, p.spm, p.trust, p.adapter, factory));
        require(relay == predicted && relay.code.length != 0 && impl.code.length != 0 && factory.code.length != 0, "ring");
        IMPL = impl; FACTORY = factory; RELAY = relay;
    }
}
