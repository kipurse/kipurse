// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
// t1515 (decision 226): KipurseOwnerRelayV1 + KipurseOwnerOpsAccountV1 + KipurseOwnerOpsFactoryV1 unit tests.
import {Test, Vm} from "forge-std/Test.sol";
import {CoinbaseSmartWallet} from "smart-wallet/CoinbaseSmartWallet.sol";
import {CoinbaseSmartWalletFactory} from "smart-wallet/CoinbaseSmartWalletFactory.sol";
import {PublicERC6492Validator} from "spm/PublicERC6492Validator.sol";
import {SpendPermissionManager} from "spm/SpendPermissionManager.sol";
import {ISpendPermissionManager} from "../src/ISpendPermissionManager.sol";
import {MockEIP3009} from "./MockEIP3009.sol";
import {PackedUserOperation} from "../src/KipurseAdapterV5.sol";
import {KipurseOwnerRelayV1} from "../src/KipurseOwnerRelayV1.sol";
import {KipurseOwnerOpsAccountV1, KipurseOwnerOpsFactoryV1} from "../src/KipurseOwnerOpsAccountV1.sol";
import {KipurseKeySeatV2} from "../src/KipurseKeySeatV2.sol";

contract MockTrust { mapping(address => bool) public paused; address public core = address(0xADA); function setPaused(bool v) external { paused[msg.sender] = v; }
    function trustOf(address, bytes32) external pure returns (uint64, uint64, bool, uint160, uint160) { return (0, 0, false, 0, 0); } }
contract MockAdapter { address public lastCaller; bytes32 public lastHash; SpendPermissionManager public spm;
    constructor(SpendPermissionManager s) { spm = s; }
    function registerPermission(ISpendPermissionManager.SpendPermission calldata p) external returns (address) {
        require(spm.isApproved(_cast(p)), "not approved"); lastCaller = msg.sender; lastHash = spm.getHash(_cast(p)); return address(0); }
    function _cast(ISpendPermissionManager.SpendPermission calldata p) internal pure returns (SpendPermissionManager.SpendPermission memory q) {
        q = SpendPermissionManager.SpendPermission(p.account, p.spender, p.token, p.allowance, p.period, p.start, p.end, p.salt, p.extraData); }
}
contract Approver { function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) { return 0x1626ba7e; } }
contract OtherApprover { uint256 x; function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) { return 0x1626ba7e; } }

contract KipurseOwnerRelayV1Test is Test {
    CoinbaseSmartWalletFactory cf; CoinbaseSmartWallet wallet; SpendPermissionManager spm; MockEIP3009 usdc;
    MockTrust trust; MockAdapter adapter; KipurseOwnerRelayV1 relay; KipurseOwnerOpsFactoryV1 opsF; KipurseOwnerOpsAccountV1 ops;
    address constant PM = 0x6C973eBe80dCD8660841D4356bf15c32460271C9;
    uint256 ownerKey = 0xB0B; address owner; uint256 subKey = 0x5B; address submitter; uint256 strangerKey = 0xBAD; address stranger;
    address approverCodeSrc; KipurseKeySeatV2 seat;

    function setUp() public {
        vm.warp(1_765_000_000);
        owner = vm.addr(ownerKey); submitter = vm.addr(subKey); stranger = vm.addr(strangerKey);
        cf = new CoinbaseSmartWalletFactory(address(new CoinbaseSmartWallet()));
        spm = new SpendPermissionManager(new PublicERC6492Validator(), address(0));
        usdc = new MockEIP3009(); trust = new MockTrust(); adapter = new MockAdapter(spm);
        approverCodeSrc = address(new Approver());
        // relay needs the ops factory address, the factory needs the implementation, the implementation needs the relay: predict the relay
        address relayAddr = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 2);
        KipurseOwnerOpsAccountV1 impl = new KipurseOwnerOpsAccountV1(address(this), PM, address(0), address(usdc), bytes32(uint256(1)), relayAddr,
            300_000, 6, 50_000);
        opsF = new KipurseOwnerOpsFactoryV1(address(impl), submitter);
        relay = new KipurseOwnerRelayV1(address(usdc), address(spm), address(trust), address(adapter), address(opsF));
        assertEq(address(relay), relayAddr);
        // t1521: a V5.5-shaped wallet: owners [Base Account, its Face ID key seat, SPM] at nonce 0; the relay is added afterwards by the owner
        seat = new KipurseKeySeatV2(address(cf), owner, address(spm), address(trust));
        bytes[] memory o = new bytes[](3); o[0] = abi.encode(owner); o[1] = abi.encode(address(seat)); o[2] = abi.encode(address(spm));
        wallet = cf.createAccount(o, 0); assertEq(seat.wallet(), address(wallet));
        vm.prank(owner); wallet.addOwnerAddress(address(relay));
        ops = KipurseOwnerOpsAccountV1(opsF.create(address(wallet)));
        vm.prank(address(wallet)); relay.bind(address(wallet), owner);
        usdc.mint(address(wallet), 100e6); usdc.mint(address(ops), 100_000);
    }

    // ---- helpers
    function _sig(uint256 k, uint8 kind, bytes memory args, uint256 fee, uint256 nonce, uint256 dl) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(k, relay.digest(address(wallet), kind, args, fee, nonce, dl)); return abi.encodePacked(r, s, v);
    }
    function _call(uint8 kind, bytes memory args, uint256 fee, uint256 nonce, address signer, bytes memory sig) internal view returns (bytes memory) {
        return abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), kind, args, fee, nonce, block.timestamp + 600, signer, sig));
    }
    function _build(uint8 kind, bytes memory args, uint256 fee, uint256 nonce) internal view returns (bytes memory) {
        return _call(kind, args, fee, nonce, owner, _sig(ownerKey, kind, args, fee, nonce, block.timestamp + 600));
    }
    function _run(uint8 kind, bytes memory args, uint256 fee, uint256 nonce) internal {
        ops.run(_call(kind, args, fee, nonce, owner, _sig(ownerKey, kind, args, fee, nonce, block.timestamp + 600)));   // this test = EntryPoint
    }

    // ---- withdraw
    function test_withdraw_toHome_feeToOps() public {
        uint256 h0 = usdc.balanceOf(owner); uint256 o0 = usdc.balanceOf(address(ops));
        _run(1, abi.encode(uint256(10e6)), 9000, 1);
        assertEq(usdc.balanceOf(owner) - h0, 10e6); assertEq(usdc.balanceOf(address(ops)) - o0, 9000); assertEq(usdc.balanceOf(address(wallet)), 100e6 - 10e6 - 9000);
    }
    function test_withdraw_all_leavesNothing() public {
        _run(1, abi.encode(type(uint256).max), 9000, 1);
        assertEq(usdc.balanceOf(address(wallet)), 0, "wallet empty"); assertEq(usdc.balanceOf(address(ops)), 0, "ops account empty too (grok #69 1)");
        assertEq(usdc.balanceOf(owner), 100e6 + 100_000, "everything reached home");
    }
    function test_withdraw_destinationIsInsideTheSignature() public {
        bytes memory args = abi.encode(uint256(1e6));
        bytes memory sig = _sig(ownerKey, 1, args, 0, 7, block.timestamp + 600);
        ops.run(_call(1, args, 0, 7, owner, sig));
        // a signature made while home was X does not work once home changes
        vm.prank(address(wallet)); CoinbaseSmartWallet(payable(address(wallet))).addOwnerAddress(stranger);
        vm.prank(address(wallet)); relay.bind(address(wallet), stranger);
        bytes memory sig2 = _sig(ownerKey, 1, args, 0, 8, block.timestamp + 600);
        vm.prank(address(wallet)); relay.bind(address(wallet), owner);
        { bytes memory c_ = _call(1, args, 0, 8, owner, sig2); vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_); }
    }

    // ---- authorisation
    function test_onlyOpsAccount_canExec() public {
        bytes memory args = abi.encode(uint256(1e6)); bytes memory sig = _sig(ownerKey, 1, args, 0, 1, block.timestamp + 600);
        vm.expectRevert(KipurseOwnerRelayV1.NotOpsAccount.selector);
        relay.exec(address(wallet), 1, args, 0, 1, block.timestamp + 600, owner, sig);
    }
    function test_signerMustBeOwner_notRelayOrSpm() public {
        bytes memory args = abi.encode(uint256(1e6));
        { bytes memory c_ = _call(1, args, 0, 1, stranger, _sig(strangerKey, 1, args, 0, 1, block.timestamp + 600)); vm.expectRevert(KipurseOwnerRelayV1.BadSigner.selector); ops.run(c_); }
        { bytes memory c_ = _call(1, args, 0, 2, address(spm), hex"00"); vm.expectRevert(KipurseOwnerRelayV1.BadSigner.selector); ops.run(c_); }
        { bytes memory c_ = _call(1, args, 0, 3, address(relay), hex"00"); vm.expectRevert(KipurseOwnerRelayV1.BadSigner.selector); ops.run(c_); }
        { bytes memory c_ = _call(1, args, 0, 4, owner, _sig(strangerKey, 1, args, 0, 4, block.timestamp + 600)); vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_); }
    }
    function test_everyFieldIsSigned() public {
        bytes memory args = abi.encode(uint256(1e6)); bytes memory sig = _sig(ownerKey, 1, args, 1000, 1, block.timestamp + 600);
        { bytes memory c_ = _call(1, abi.encode(uint256(2e6)), 1000, 1, owner, sig); vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_); }   // amount
        { bytes memory c_ = _call(1, args, 2000, 1, owner, sig); vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_); }                        // fee
        { bytes memory c_ = _call(2, abi.encode(true), 1000, 1, owner, sig); vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_); }             // kind
    }
    function test_nonceOnce_deadline_feeCap() public {
        _run(1, abi.encode(uint256(1e6)), 0, 5);
        bytes memory args = abi.encode(uint256(1e6));
        { bytes memory c_ = _call(1, args, 0, 5, owner, _sig(ownerKey, 1, args, 0, 5, block.timestamp + 600)); vm.expectRevert(KipurseOwnerRelayV1.NonceUsed.selector); ops.run(c_); }
        bytes memory late = abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), 1, args, 0, 6, block.timestamp - 1, owner, _sig(ownerKey, 1, args, 0, 6, block.timestamp - 1)));
        vm.expectRevert(KipurseOwnerRelayV1.Expired.selector); ops.run(late);
        { bytes memory c_ = _build(1, args, 250_001, 9); vm.expectRevert(KipurseOwnerRelayV1.FeeTooHigh.selector); ops.run(c_); }
        { bytes memory c_ = _build(2, abi.encode(true), 50_001, 10); vm.expectRevert(KipurseOwnerRelayV1.FeeTooHigh.selector); ops.run(c_); }
    }
    function test_run_onlyEntryPoint_onlyOwnWallet() public {
        bytes memory c = _call(1, abi.encode(uint256(1)), 0, 1, owner, hex"00");
        vm.prank(stranger); vm.expectRevert(KipurseOwnerOpsAccountV1.NotEntryPoint.selector); ops.run(c);
        bytes memory other = abi.encodeCall(KipurseOwnerRelayV1.exec, (address(0xdead), 1, abi.encode(uint256(1)), 0, 1, block.timestamp, owner, hex"00"));
        vm.expectRevert(KipurseOwnerOpsAccountV1.WrongWallet.selector); ops.run(other);
        vm.expectRevert(KipurseOwnerOpsAccountV1.Target.selector); ops.run(abi.encodeCall(KipurseOwnerRelayV1.bind, (address(wallet), stranger)));
    }

    // ---- other kinds
    function test_setPaused_calledByWallet() public {
        _run(2, abi.encode(true), 3000, 1); assertTrue(trust.paused(address(wallet)));
        _run(2, abi.encode(false), 3000, 2); assertFalse(trust.paused(address(wallet)));
    }
    function _perm(uint256 salt) internal view returns (ISpendPermissionManager.SpendPermission memory p) {
        p = ISpendPermissionManager.SpendPermission(address(wallet), address(adapter), address(usdc), 5e6, 1 days, uint48(block.timestamp), uint48(block.timestamp + 30 days), salt, "");
    }
    function test_registerPermission_approveRevokeRegister() public {
        ISpendPermissionManager.SpendPermission memory p = _perm(1);
        _run(3, abi.encode(p, p, false), 3000, 1);
        assertEq(adapter.lastCaller(), address(wallet));
        ISpendPermissionManager.SpendPermission memory q = _perm(2);
        _run(3, abi.encode(q, p, true), 3000, 2);
        SpendPermissionManager.SpendPermission memory pc = SpendPermissionManager.SpendPermission(p.account, p.spender, p.token, p.allowance, p.period, p.start, p.end, p.salt, p.extraData);
        assertTrue(spm.isRevoked(pc), "old one revoked");
        ISpendPermissionManager.SpendPermission memory bad = _perm(3); bad.account = stranger;
        { bytes memory c_ = _build(3, abi.encode(bad, p, false), 0, 3); vm.expectRevert(KipurseOwnerRelayV1.BadPermission.selector); ops.run(c_); }
    }
    uint256 constant GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296;
    uint256 constant GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5;
    function test_setPhoneKey_rotatesAndClearsTheWalletsKeySeat() public {
        _run(4, abi.encode(address(seat), GX, GY), 3000, 1);
        assertEq(seat.x(), GX); assertEq(seat.y(), GY); assertEq(seat.keyEpoch(), 1);
        _run(4, abi.encode(address(seat), uint256(0), uint256(0)), 0, 2);
        assertEq(seat.x(), 0); assertEq(seat.keyEpoch(), 2, "x = y = 0 clears the key");
    }
    /// grok #78 M25: the seat address is part of what the owner signs (a mutant that hashes address(0) instead of the seat must fail)
    function test_setPhoneKey_seatIsSigned() public view {
        uint256 dl = block.timestamp + 600;
        assertTrue(relay.digest(address(wallet), 4, abi.encode(address(seat), GX, GY), 0, 1, dl) != relay.digest(address(wallet), 4, abi.encode(address(0xBEEF), GX, GY), 0, 1, dl));
        assertTrue(relay.digest(address(wallet), 4, abi.encode(address(seat), GX, GY), 0, 1, dl) != relay.digest(address(wallet), 4, abi.encode(address(seat), GX, GY + 1), 0, 1, dl));
    }
    function test_setPhoneKey_onlyThisWalletsSeat() public {
        KipurseKeySeatV2 other = new KipurseKeySeatV2(address(cf), stranger, address(spm), address(trust));   // a seat built for another wallet
        { bytes memory c_ = _build(4, abi.encode(address(other), GX, GY), 0, 1); vm.expectRevert(KipurseOwnerRelayV1.BadApprover.selector); ops.run(c_); }
        { bytes memory c_ = _build(4, abi.encode(stranger, GX, GY), 0, 2); vm.expectRevert(KipurseOwnerRelayV1.BadApprover.selector); ops.run(c_); }
        { bytes memory c_ = _build(4, abi.encode(address(seat), uint256(1), uint256(2)), 0, 3); vm.expectRevert(); ops.run(c_); }   // off-curve: the seat refuses
    }
    function test_setSubmitter_ownerSignedOnly() public {
        _run(5, abi.encode(stranger), 0, 1); assertEq(ops.submitter(), stranger);
        vm.expectRevert(KipurseOwnerOpsAccountV1.NotRelay.selector); ops.setSubmitter(owner);
        // grok #70 M-1: the wallet itself (owner's own self-paid transaction) can always repair it; never to zero
        vm.prank(address(wallet)); ops.setSubmitter(submitter); assertEq(ops.submitter(), submitter);
        { bytes memory c_ = _build(5, abi.encode(address(0)), 0, 2); vm.expectRevert(KipurseOwnerOpsAccountV1.BadTo.selector); ops.run(c_); }
        vm.prank(address(wallet)); vm.expectRevert(KipurseOwnerOpsAccountV1.BadTo.selector); ops.setSubmitter(address(0));
    }

    // ---- bind
    function test_bind_rules() public {
        vm.expectRevert(KipurseOwnerRelayV1.NotOpsAccount.selector); vm.prank(stranger); relay.bind(address(wallet), owner);
        vm.expectRevert(KipurseOwnerRelayV1.BadHome.selector); vm.prank(address(wallet)); relay.bind(address(wallet), stranger);
        vm.expectRevert(KipurseOwnerRelayV1.BadHome.selector); vm.prank(address(wallet)); relay.bind(address(wallet), address(spm));
        vm.expectRevert(KipurseOwnerRelayV1.AlreadyBound.selector); vm.prank(address(ops)); relay.bind(address(wallet), owner);
    }

    // ---- ERC-4337 validation
    function _op(uint256 key, uint256 day, uint256 seq, bytes memory cd, address pm) internal view returns (PackedUserOperation memory o, bytes32 h) {
        o.sender = address(ops); o.nonce = (day << 64) | seq; o.callData = cd; o.paymasterAndData = abi.encodePacked(pm, bytes32(0));
        h = keccak256(abi.encode("op", o.nonce, cd));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h))); o.signature = abi.encodePacked(r, s, v);
    }
    function test_validate_submitter_daily_window() public {
        uint256 day = block.timestamp / 86400; bytes memory cd = abi.encodeCall(KipurseOwnerOpsAccountV1.sweep, ());
        (PackedUserOperation memory o, bytes32 h) = _op(subKey, day, 0, cd, PM);
        uint256 vd = ops.validateUserOp(o, h, 0);
        assertEq(vd & 1, 0, "submitter ok"); assertEq(uint48(vd >> 160), day * 86400 + 86399, "validUntil = end of that day"); assertEq(uint48(vd >> 208), day * 86400, "validAfter");
        (o, h) = _op(subKey, day, 5, cd, PM); assertEq(ops.validateUserOp(o, h, 0) & 1, 0, "6th op of the day ok");
        (o, h) = _op(subKey, day, 6, cd, PM); assertEq(ops.validateUserOp(o, h, 0) & 1, 1, "7th op of the day fails");
        (o, h) = _op(strangerKey, day, 0, cd, PM); assertEq(ops.validateUserOp(o, h, 0) & 1, 1, "only the submitter can submit");
        (o, h) = _op(subKey, day, 0, cd, address(0xBEEF)); vm.expectRevert(KipurseOwnerOpsAccountV1.Target.selector); ops.validateUserOp(o, h, 0);
        (o, h) = _op(subKey, day, 0, abi.encodeCall(KipurseOwnerOpsAccountV1.setSubmitter, (stranger)), PM); vm.expectRevert(KipurseOwnerOpsAccountV1.Target.selector); ops.validateUserOp(o, h, 0);
        (o, h) = _op(subKey, day, 0, cd, PM); vm.expectRevert(KipurseOwnerOpsAccountV1.NoEth.selector); ops.validateUserOp(o, h, 1);
        vm.prank(stranger); vm.expectRevert(KipurseOwnerOpsAccountV1.NotEntryPoint.selector); ops.validateUserOp(o, h, 0);
    }
    /// grok #69 5: validation and the Circle-permit 1271 read ONLY this account's own storage (ERC-7562) and give the same answer at any time
    function test_validation_readsOnlyOwnStorage_noTimeDependence() public {
        uint256 day = block.timestamp / 86400; bytes memory cd = abi.encodeCall(KipurseOwnerOpsAccountV1.sweep, ());
        (PackedUserOperation memory o, bytes32 h) = _op(subKey, day, 0, cd, PM);
        vm.record(); uint256 a = ops.validateUserOp(o, h, 0);
        (bytes32[] memory reads,) = vm.accesses(address(ops)); assertGt(reads.length, 0);
        vm.warp(block.timestamp + 3 days); assertEq(ops.validateUserOp(o, h, 0), a, "same result at another time (no TIMESTAMP)");
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", bytes32(uint256(1)), keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), address(ops), PM, uint256(300_000), uint256(0), uint256(9e9)))));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(subKey, d);
        bytes memory sig = abi.encode(PM, uint256(300_000), uint256(0), uint256(9e9), abi.encodePacked(r, s, v));
        vm.record(); assertEq(ops.isValidSignature(d, sig), bytes4(0x1626ba7e));
        (bytes32[] memory r2,) = vm.accesses(address(usdc)); assertEq(r2.length, 0, "no USDC storage read");
    }

    // ---- opening a new wallet (grok #69 4)
    function _owners(address home) internal view returns (bytes[] memory o) {
        o = new bytes[](3); o[0] = abi.encode(home); o[1] = abi.encode(address(spm)); o[2] = abi.encode(address(relay));
    }
    /// t1520: the ops account can no longer open a wallet on a submitter signature (opening needs the server's Coinbase check + the
    /// owner's own Base Account batch); a userOp calling the old open selector is refused in validation
    function test_noOpenOnOpsAccount() public {
        bytes4 openSel = bytes4(keccak256("open(bytes[],uint256,address)"));
        (bool ok,) = address(ops).call(abi.encodeWithSelector(openSel, new bytes[](0), uint256(0), owner)); assertFalse(ok, "no open function");
        (PackedUserOperation memory o, bytes32 h) = _op(subKey, block.timestamp / 86400, 0, abi.encodeWithSelector(openSel, new bytes[](0), uint256(0), owner), PM);
        vm.expectRevert(KipurseOwnerOpsAccountV1.Target.selector); ops.validateUserOp(o, h, 0);
    }
    function test_opsAddress_dependsOnlyOnWallet_initOnce() public {
        assertEq(opsF.predict(address(wallet)), address(ops)); assertEq(opsF.create(address(wallet)), address(ops));
        vm.expectRevert(KipurseOwnerOpsAccountV1.Inited.selector); ops.init(stranger, stranger);
        assertEq(relay.opsAccountOf(address(wallet)), address(ops));
    }
    function test_payOut_relayOnly_toHomeOnly() public {
        vm.expectRevert(KipurseOwnerOpsAccountV1.NotRelay.selector); ops.payOut(owner);
        vm.prank(address(relay)); vm.expectRevert(KipurseOwnerOpsAccountV1.BadTo.selector); ops.payOut(stranger);
    }
    // ---- grok #70 review cases
    function _base() internal returns (CoinbaseSmartWallet b) {
        bytes[] memory o = new bytes[](1); o[0] = abi.encode(owner); b = cf.createAccount(o, 42);
        vm.prank(address(wallet)); wallet.addOwnerAddress(address(b));
        vm.prank(address(wallet)); relay.bind(address(wallet), address(b));
    }
    /// M-4: the real signer is a Base Account (Coinbase Smart Wallet): nested ERC-1271 with replaySafeHash + SignatureWrapper
    function test_nestedBaseAccountSigner_withdrawToHome() public {
        CoinbaseSmartWallet b = _base(); bytes memory args = abi.encode(uint256(3e6)); uint256 dl = block.timestamp + 600;
        bytes32 d = relay.digest(address(wallet), 1, args, 4000, 77, dl);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, b.replaySafeHash(d));
        bytes memory sig = abi.encode(CoinbaseSmartWallet.SignatureWrapper(0, abi.encodePacked(r, s, v)));
        uint256 h0 = usdc.balanceOf(address(b));
        ops.run(abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), 1, args, 4000, 77, dl, address(b), sig)));
        assertEq(usdc.balanceOf(address(b)) - h0, 3e6);
        (v, r, s) = vm.sign(ownerKey, d); bytes memory raw = abi.encode(CoinbaseSmartWallet.SignatureWrapper(0, abi.encodePacked(r, s, v)));
        bytes memory c_ = abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), 1, args, 4000, 78, dl, address(b), raw));
        vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_);
    }
    /// M-3: an ERC-6492-wrapped signature (undeployed Base Account) is refused; the gateway blocks this case before submitting
    function test_erc6492WrappedSignatureRefused() public {
        CoinbaseSmartWallet b = _base(); bytes memory args = abi.encode(uint256(1e6)); uint256 dl = block.timestamp + 600;
        bytes32 d = relay.digest(address(wallet), 1, args, 0, 79, dl);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, b.replaySafeHash(d));
        bytes memory inner = abi.encode(CoinbaseSmartWallet.SignatureWrapper(0, abi.encodePacked(r, s, v)));
        bytes memory w6492 = abi.encodePacked(abi.encode(address(cf), hex"00", inner), bytes32(0x6492649264926492649264926492649264926492649264926492649264926492));
        bytes memory c_ = abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), 1, args, 0, 79, dl, address(b), w6492));
        vm.expectRevert(KipurseOwnerRelayV1.BadSignature.selector); ops.run(c_);
    }
    /// L-1: the per-op permit cap in isolation (correct digest for MAX_GAS_PER_OP + 1, correctly signed) is refused; the cap itself is accepted
    function test_permitCapIsolated() public {
        bytes32 T = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
        bytes32 d1 = keccak256(abi.encodePacked("\x19\x01", bytes32(uint256(1)), keccak256(abi.encode(T, address(ops), PM, uint256(300_001), uint256(0), uint256(9e9)))));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(subKey, d1);
        assertEq(ops.isValidSignature(d1, abi.encode(PM, uint256(300_001), uint256(0), uint256(9e9), abi.encodePacked(r, s, v))), bytes4(0xffffffff));
        bytes32 d0 = keccak256(abi.encodePacked("\x19\x01", bytes32(uint256(1)), keccak256(abi.encode(T, address(ops), PM, uint256(300_000), uint256(0), uint256(9e9)))));
        (v, r, s) = vm.sign(subKey, d0);
        assertEq(ops.isValidSignature(d0, abi.encode(PM, uint256(300_000), uint256(0), uint256(9e9), abi.encodePacked(r, s, v))), bytes4(0x1626ba7e));
    }
    function test_sweep_onlyToWallet() public {
        usdc.mint(address(ops), 1e6); uint256 w0 = usdc.balanceOf(address(wallet));
        vm.prank(stranger); ops.sweep();
        assertEq(usdc.balanceOf(address(wallet)) - w0, 1e6 + 100_000 - 50_000); assertEq(usdc.balanceOf(address(ops)), 50_000);
    }
}
