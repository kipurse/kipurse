// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import "./KipurseKeySeatV2.t.sol";

/// Evidence for website claim "the phone key cannot change the wallet's owners" (Claude #234 item 4).
/// Test: shows a REAL phone signature (valid kind, valid body, signed by the current key) is accepted only
/// when the presented hash is wallet.replaySafeHash(seat.ownerDigest(struct)); the raw digest, a raw UserOp hash, or a
/// replaySafeHash of an addOwnerAddress call is rejected, both at the seat and through the wallet's ERC-1271 entry.
contract KeySeatV2RawHashEvidenceTest is KipurseKeySeatV2Test {
    function _low(bytes32 s) internal pure returns (uint256) { return uint256(s) > P256_N / 2 ? P256_N - uint256(s) : uint256(s); }

    function test_evidence_real_kind_signature_rejected_for_raw_digest_userophash_and_addowner() public {
        ownerSends(setKeyCall(PK1));
        KipurseTrustV5.TrustParams memory t = shopTrust(); bytes32 n = keccak256("n"); uint256 dl_ = t.expiry;
        bytes memory body = abi.encode(t, n, dl_);
        bytes32 dg = inlineDigest(address(wallet), t, n, dl_);
        bytes32 h = wallet.replaySafeHash(dg);
        (bytes32 r, bytes32 s) = vm.signP256(PK1, h);
        bytes memory data = abi.encode(uint8(6), body, uint256(r), _low(s));
        assertEq(seat.isValidSignature(h, data), bytes4(0x1626ba7e), "control: correct replay-safe Kipurse digest accepted");

        // raw (not replay-safe) Kipurse digest
        assertEq(seat.isValidSignature(dg, data), bytes4(0xffffffff), "raw digest refused");
        // a raw UserOperation hash (validateUserOp forwards userOpHash unwrapped to the owner)
        bytes32 userOpHash = keccak256(abi.encode("userOp", address(wallet), uint256(0)));
        (bytes32 r2, bytes32 s2) = vm.signP256(PK1, userOpHash);
        assertEq(seat.isValidSignature(userOpHash, abi.encode(uint8(6), body, uint256(r2), _low(s2))), bytes4(0xffffffff), "raw userOpHash refused even if phone signed it");
        // ERC-1271 message = addOwnerAddress(attacker): wallet wraps it, seat sees replaySafeHash(addOwner...) != replaySafeHash(Kipurse digest)
        bytes32 addOwnerMsg = keccak256(abi.encodeWithSignature("addOwnerAddress(address)", address(0xBAD)));
        bytes32 hw = wallet.replaySafeHash(addOwnerMsg);
        (bytes32 r3, bytes32 s3) = vm.signP256(PK1, hw);
        bytes memory w = abi.encode(CoinbaseSmartWallet.SignatureWrapper(SEAT_IDX, abi.encode(uint8(6), body, uint256(r3), _low(s3))));
        assertEq(wallet.isValidSignature(addOwnerMsg, w), bytes4(0xffffffff), "wallet ERC-1271 refuses phone sig over addOwner message");
        bytes memory w2 = abi.encode(CoinbaseSmartWallet.SignatureWrapper(SEAT_IDX, data));
        assertEq(wallet.isValidSignature(dg, w2), bytes4(0x1626ba7e), "control: wallet ERC-1271 accepts the Kipurse digest");
    }

    function test_evidence_kind4_payment_approval_rejected_for_raw_userophash() public {
        ownerSends(setKeyCall(PK1));
        bytes32 key = keccak256("purchase"); address payee = shop; uint256 amt = 1e6; uint256 dl_ = block.timestamp + 600;
        bytes memory body = abi.encode(key, payee, amt, dl_);
        bytes32 sh = seat.structHashOf(4, body);
        assertTrue(sh != bytes32(0));
        bytes32 h = wallet.replaySafeHash(seat.ownerDigest(sh));
        (bytes32 r, bytes32 s) = vm.signP256(PK1, h);
        assertEq(seat.isValidSignature(h, abi.encode(uint8(4), body, uint256(r), _low(s))), bytes4(0x1626ba7e), "control kind 4 accepted");
        bytes32 userOpHash = keccak256("raw userOpHash");
        (bytes32 r2, bytes32 s2) = vm.signP256(PK1, userOpHash);
        assertEq(seat.isValidSignature(userOpHash, abi.encode(uint8(4), body, uint256(r2), _low(s2))), bytes4(0xffffffff), "kind 4 over raw userOpHash refused");
        assertEq(seat.isValidSignature(seat.ownerDigest(sh), abi.encode(uint8(4), body, uint256(r), _low(s))), bytes4(0xffffffff), "kind 4 over raw digest refused");
    }
}
