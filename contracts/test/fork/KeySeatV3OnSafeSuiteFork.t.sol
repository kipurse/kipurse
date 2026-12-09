// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
// t1600 (decision 282), reviewer point 4: KeySeatV3 against the LIVE v5.5s suite (Safe-administered trust 0x1de5…C171) on a
// Base mainnet fork. A v5.5s wallet [Base Account, KeySeatV2(TRUST_S), SPM] gets V3 added with addOwnerAddress (no new wallet,
// no move); the same digests validate through V2 and V3; rotation kills the used key. Skipped without FORK_URL. Sends nothing.
import {Test} from "forge-std/Test.sol";
import {CoinbaseSmartWallet} from "smart-wallet/CoinbaseSmartWallet.sol";
import {CoinbaseSmartWalletFactory} from "smart-wallet/CoinbaseSmartWalletFactory.sol";
import {KipurseKeySeatV2} from "../../src/KipurseKeySeatV2.sol";
import {KipurseKeySeatV3} from "../../src/KipurseKeySeatV3.sol";
import {IKipurseSigVerifier} from "../../src/IKipurseSigVerifier.sol";
interface ITrustCore { function core() external view returns (address); }

contract KeySeatV3OnSafeSuiteForkTest is Test {
    address constant SPM = 0xf85210B21cC50302F477BA56686d2019dC9b67Ad;
    address constant CBSW_FACTORY = 0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842;
    address constant TRUST_S = 0x1de518fAA5BbA3100e57f46B0B29b130462FC171;
    address constant ADAPTER_S = 0xB885E42469ff21e151199786f0bbe482F960918d;
    uint256 constant P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 constant PK = uint256(keccak256("t1600-phone-a")) % 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 constant PK2 = uint256(keccak256("t1600-phone-b")) % 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    address owner; CoinbaseSmartWallet wallet; KipurseKeySeatV2 seat2; KipurseKeySeatV3 seat3; uint256 idx3; bool on;

    function setUp() public {
        string memory u = vm.envOr("FORK_URL", string(""));
        if (bytes(u).length == 0) return;
        vm.createSelectFork(u); on = true;
        owner = vm.addr(uint256(keccak256("t1600-fork-owner")));
        assertEq(ITrustCore(TRUST_S).core(), ADAPTER_S, "live v5.5s trust -> adapter");
        seat2 = new KipurseKeySeatV2(CBSW_FACTORY, owner, SPM, TRUST_S);
        bytes[] memory o = new bytes[](3); o[0] = abi.encode(owner); o[1] = abi.encode(address(seat2)); o[2] = abi.encode(SPM);
        wallet = CoinbaseSmartWalletFactory(CBSW_FACTORY).createAccount(o, 0);
        (uint256 x, uint256 y) = vm.publicKeyP256(PK);
        vm.prank(owner); wallet.execute(address(seat2), 0, abi.encodeCall(KipurseKeySeatV2.setKey, (x, y)));
        seat3 = new KipurseKeySeatV3{salt: keccak256("kipurse-key-seat-v3")}(address(wallet), TRUST_S);
        vm.prank(owner); wallet.addOwnerAddress(address(seat3)); idx3 = wallet.nextOwnerIndex() - 1;
        bytes32 h = seat3.commit(x, y, "");
        vm.prank(owner); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.setKeyHash, (h, IKipurseSigVerifier(address(0)))));
    }
    function _sig(uint256 pk, bytes32 h) internal pure returns (uint256 r_, uint256 s_) {
        (bytes32 r, bytes32 s) = vm.signP256(pk, h); r_ = uint256(r); s_ = uint256(s); if (s_ > P256_N / 2) s_ = P256_N - s_;
    }
    function _v3(uint256 pk, uint8 kind, bytes memory body, bytes32 d) internal view returns (bytes memory) {
        (uint256 x, uint256 y) = vm.publicKeyP256(pk); (uint256 r, uint256 s) = _sig(pk, wallet.replaySafeHash(d));
        return abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(kind, body, KipurseKeySeatV3.Proof(x, y, r, s, "", ""))));
    }
    function _v2(uint256 pk, uint8 kind, bytes memory body, bytes32 d) internal view returns (bytes memory) {
        (uint256 r, uint256 s) = _sig(pk, wallet.replaySafeHash(d));
        return abi.encode(CoinbaseSmartWallet.SignatureWrapper(1, abi.encode(kind, body, r, s)));
    }
    function test_fork_v55s_same_digest_and_rotation() public {
        if (!on) return;
        assertEq(seat3.adapter(), ADAPTER_S);
        bytes32 key = keccak256("order"); uint256 dline = block.timestamp + 600; address payee = address(0x7777);
        bytes memory body = abi.encode(key, payee, uint256(3e6), dline);
        assertEq(seat2.structHashOf(4, body), seat3.structHashOf(4, body));
        bytes32 d = seat3.ownerDigest(seat3.structHashOf(4, body));
        assertEq(d, seat2.ownerDigest(seat2.structHashOf(4, body)), "same v5.5s digest");
        assertEq(wallet.isValidSignature(d, _v2(PK, 4, body, d)), bytes4(0x1626ba7e), "V2 on v5.5s");
        assertEq(wallet.isValidSignature(d, _v3(PK, 4, body, d)), bytes4(0x1626ba7e), "V3 on v5.5s");
        // no public key at rest in V3
        (uint256 x, uint256 y) = vm.publicKeyP256(PK);
        for (uint256 i = 0; i < 8; i++) { uint256 v = uint256(vm.load(address(seat3), bytes32(i))); assertTrue(v != x && v != y); }
        // rotate A -> B; A dead, B valid
        (uint256 bx, uint256 by) = vm.publicKeyP256(PK2); bytes32 nh = seat3.commit(bx, by, ""); uint64 e = seat3.keyEpoch();
        (uint256 r, uint256 s) = _sig(PK, seat3.rotateDigest(e, nh));
        seat3.rotate(e, nh, KipurseKeySeatV3.Proof(x, y, r, s, "", ""));
        assertEq(wallet.isValidSignature(d, _v3(PK, 4, body, d)), bytes4(0xffffffff), "used key dead");
        assertEq(wallet.isValidSignature(d, _v3(PK2, 4, body, d)), bytes4(0x1626ba7e), "next key valid");
    }
}
