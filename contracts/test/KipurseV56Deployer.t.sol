// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
// t1521: KipurseV56Deployer creates the V5.6 ring (ops implementation -> relay -> ops factory -> implementation) in ONE constructor.
import {Test} from "forge-std/Test.sol";
import {KipurseV56Deployer, P} from "../src/KipurseV56Deployer.sol";
import {KipurseOwnerOpsAccountV1, KipurseOwnerOpsFactoryV1} from "../src/KipurseOwnerOpsAccountV1.sol";
import {KipurseOwnerRelayV1} from "../src/KipurseOwnerRelayV1.sol";

contract KipurseV56DeployerTest is Test {
    function _p() internal pure returns (P memory p) {
        p = P(0x0000000071727De22E5E9d8BAf0edAc6f37da032, 0x6C973eBe80dCD8660841D4356bf15c32460271C9, address(0), address(0x833), bytes32(uint256(1)),
              300_000, 6, 50_000, address(0x5B), address(0x5), address(0x7), address(0xA));
    }
    function test_ringClosed_params_atomic() public {
        KipurseV56Deployer d = new KipurseV56Deployer{salt: bytes32("kipurse-v56")}(_p());
        KipurseOwnerOpsAccountV1 impl = KipurseOwnerOpsAccountV1(d.IMPL()); KipurseOwnerOpsFactoryV1 f = KipurseOwnerOpsFactoryV1(d.FACTORY()); KipurseOwnerRelayV1 r = KipurseOwnerRelayV1(d.RELAY());
        assertEq(address(impl), vm.computeCreateAddress(address(d), 1)); assertEq(address(f), vm.computeCreateAddress(address(d), 2)); assertEq(address(r), vm.computeCreateAddress(address(d), 3));
        assertEq(address(impl.RELAY()), address(r)); assertEq(f.implementation(), address(impl)); assertEq(address(r.OPS_FACTORY()), address(f));
        assertEq(f.defaultSubmitter(), address(0x5B)); assertEq(impl.MAX_GAS_PER_OP(), 300_000); assertEq(impl.DAILY_N(), 6); assertEq(impl.KEEP(), 50_000);
        assertEq(impl.PAYMASTER2(), address(0)); assertEq(r.SPM(), address(0x5)); assertEq(r.TRUST(), address(0x7)); assertEq(r.ADAPTER(), address(0xA));
        assertEq(r.opsAccountOf(address(0x1234)), f.predict(address(0x1234)));
        assertEq(impl.wallet(), address(1), "the implementation itself is never usable");
    }
    function test_initcodeFitsEIP3860() public pure {
        bytes memory ic = abi.encodePacked(type(KipurseV56Deployer).creationCode, abi.encode(_p()));
        assertLt(ic.length, 49_152, "the CREATE2 initcode must fit EIP-3860");
    }
    function test_addressIsFixedByInitcode() public {
        bytes memory ic = abi.encodePacked(type(KipurseV56Deployer).creationCode, abi.encode(_p()));
        address want = vm.computeCreate2Address(bytes32("x"), keccak256(ic), address(this));
        KipurseV56Deployer a = new KipurseV56Deployer{salt: bytes32("x")}(_p());
        assertEq(address(a), want, "anyone deploying the same init code gets the same contracts: nothing to front-run");
    }
}
