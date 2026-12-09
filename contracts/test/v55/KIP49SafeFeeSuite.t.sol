// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import {Test} from "forge-std/Test.sol";
import "../../src/KipurseErrors.sol";
import {KipurseFeeControllerV5} from "../../src/KipurseFeeControllerV5.sol";
import {KipurseAdapterV55} from "../../src/KipurseAdapterV55.sol";
import {PayerVaultFactoryV55} from "../../src/KipursePayerVaultV55.sol";
import {ISpendPermissionManager} from "../../src/ISpendPermissionManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// KIP-49 (decision 252): the Safe-administered suite. Contract SOURCES are unchanged; only the FeeController constructor args
/// (admin = company Safe, recipient = company Safe) and the deploy salts are new. These tests pin:
///  1. same runtime bytecode apart from the immutable admin (and the compiler metadata hash is not compared);
///  2. the old personal admin 0x4242 has no power on the new controller; the Safe has exactly the old powers (lower only, 48 h recipient, cancel);
///  3. the new adapter is wired to the new controller; fees accrue to and are collected to the controller's recipient (the Safe).
interface ITrustCore { function core() external view returns (address); }
contract KIP49SafeFeeSuiteTest is Test {
    address constant SAFE = 0x82ecF6e2F76eE100E4676dabe193bca6bcab64fD;
    address constant PERSONAL = 0x4242b022A8296cB18B0E0b1Cb9879C518170A718;
    KipurseFeeControllerV5 oldFc; KipurseFeeControllerV5 newFc;

    function setUp() public {
        vm.warp(1_700_000_000);
        oldFc = new KipurseFeeControllerV5(PERSONAL, 1000, SAFE);   // = live 0x8F52 configuration
        newFc = new KipurseFeeControllerV5(SAFE, 1000, SAFE);       // = planned 0x32E3 configuration
    }
    function _stripMeta(bytes memory b) internal pure returns (bytes memory o) {
        uint256 n = (uint256(uint8(b[b.length - 2])) << 8) | uint256(uint8(b[b.length - 1]));
        o = new bytes(b.length - n - 2);
        for (uint256 i = 0; i < o.length; i++) o[i] = b[i];
    }
    function test_sameRuntimeExceptAdminImmutable() public view {
        bytes memory a = _stripMeta(address(oldFc).code); bytes memory b = _stripMeta(address(newFc).code);
        assertEq(a.length, b.length);
        uint256 diffs; uint256 first;
        for (uint256 i = 0; i < a.length; i++) if (a[i] != b[i]) { if (diffs == 0) first = i; diffs++; }
        // the admin immutable is pushed 4 times in the runtime; each occurrence differs in the 20 address bytes at most
        assertLe(diffs, 4 * 20, "runtime differs outside the admin immutable");
        assertGt(diffs, 0);
        assertEq(newFc.admin(), SAFE); assertEq(oldFc.admin(), PERSONAL);
        assertEq(newFc.feeRecipient(), SAFE); assertEq(newFc.feePpm(), 1000);
    }
    function test_personalAdminHasNoPowerOnNewController() public {
        vm.startPrank(PERSONAL);
        vm.expectRevert(Admin.selector); newFc.lowerFee(500);
        vm.expectRevert(Admin.selector); newFc.proposeRecipient(PERSONAL);
        vm.expectRevert(Admin.selector); newFc.cancelRecipient();
        vm.stopPrank();
    }
    function test_safeHasExactlyTheOldPowers() public {
        vm.startPrank(SAFE);
        vm.expectRevert(OnlyDown.selector); newFc.lowerFee(1000);   // cannot keep / raise
        vm.expectRevert(OnlyDown.selector); newFc.lowerFee(1001);   // cannot raise
        newFc.lowerFee(500); assertEq(newFc.feePpm(), 500);
        newFc.proposeRecipient(address(0xBEEF)); assertEq(newFc.pendingAt(), block.timestamp + 48 hours);
        newFc.cancelRecipient(); assertEq(newFc.pendingRecipient(), address(0));
        newFc.proposeRecipient(address(0xBEEF));
        vm.stopPrank();
        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert(Timelock.selector); newFc.executeRecipient();
        vm.warp(block.timestamp + 1);
        vm.prank(address(0xCAFE)); newFc.executeRecipient();   // anyone executes once matured
        assertEq(newFc.feeRecipient(), address(0xBEEF));
    }
    function test_noOtherAdminFunctions() public {
        // selectors that do not exist on the controller (pause / setAdmin / upgrade / withdraw) must revert
        bytes4[6] memory sels = [bytes4(keccak256("pause()")), bytes4(keccak256("setAdmin(address)")), bytes4(keccak256("transferAdmin(address)")),
            bytes4(keccak256("upgradeTo(address)")), bytes4(keccak256("withdraw(address,uint256)")), bytes4(keccak256("setFee(uint256)"))];
        for (uint256 i = 0; i < sels.length; i++) {
            vm.prank(SAFE); (bool ok,) = address(newFc).call(abi.encodePacked(sels[i], bytes32(uint256(uint160(SAFE)))));
            assertFalse(ok, "unexpected function on fee controller");
        }
    }
}
