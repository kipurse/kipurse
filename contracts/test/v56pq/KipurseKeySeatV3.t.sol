// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import "../v55/V55Base.t.sol";
import {KipurseKeySeatV3} from "../../src/KipurseKeySeatV3.sol";
import {IKipurseSigVerifier} from "../../src/IKipurseSigVerifier.sol";

/// Toy second scheme for the tests only: "signature" = keccak256(digest, pubKey). Stands in for a hash-based one-time signature
/// or an ML-DSA precompile wrapper; what is tested is the seat's hybrid rule (both must pass), not this scheme.
contract ToyVerifier is IKipurseSigVerifier {
    function verify(bytes32 digest, bytes calldata pubKey, bytes calldata sig) external pure returns (bool) {
        return sig.length == 32 && bytes32(sig) == keccak256(abi.encode(digest, pubKey));
    }
}
contract AlwaysTrueVerifier is IKipurseSigVerifier {
    function verify(bytes32, bytes calldata, bytes calldata) external pure returns (bool) { return true; }
}
contract RevertingVerifier is IKipurseSigVerifier {
    function verify(bytes32, bytes calldata, bytes calldata) external pure returns (bool) { revert("boom"); }
}

/// t1600 (decision 282): KipurseKeySeatV3 = V2 digests + key commitment (no public key at rest) + rotate-on-use + hybrid slot.
/// Added to an existing V5.5 wallet with addOwnerAddress (the V5.6 "add phone key" shape); V5.5 adapter / trust unchanged.
contract KipurseKeySeatV3Test is V55Base {
    KipurseKeySeatV3 seat3; uint256 idx3;
    uint256 constant A = 0xA11CE0FF1CE; uint256 constant B = 0xB0B0B0B0B; uint256 constant C = 0xC0FFEE;
    address shop = address(0x5409); uint256 ref;

    function setUp() public override {
        super.setUp();
        seat3 = new KipurseKeySeatV3{salt: keccak256("kipurse-key-seat-v3")}(address(wallet), address(t5));
        vm.prank(owner); wallet.addOwnerAddress(address(seat3));
        idx3 = wallet.nextOwnerIndex() - 1;
        commitKey(A, "");
    }

    // ---------------- helpers ----------------
    function hashOf(uint256 pk, bytes memory pk2) internal view returns (bytes32) {
        (uint256 x, uint256 y) = vm.publicKeyP256(pk); return seat3.commit(x, y, pk2);
    }
    function commitKey(uint256 pk, bytes memory pk2) internal { commitKeyWith(pk, pk2, IKipurseSigVerifier(address(0))); }
    function commitKeyWith(uint256 pk, bytes memory pk2, IKipurseSigVerifier v) internal {
        bytes32 h = hashOf(pk, pk2);
        vm.prank(owner); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.setKeyHash, (h, v)));
    }
    function proofOf(uint256 pk, bytes32 h, bytes memory pk2, bytes memory sig2) internal view returns (KipurseKeySeatV3.Proof memory pr) {
        (uint256 x, uint256 y) = vm.publicKeyP256(pk);
        (bytes32 r, bytes32 s) = vm.signP256(pk, h);
        uint256 su = uint256(s); if (su > P256_N / 2) su = P256_N - su;
        pr = KipurseKeySeatV3.Proof(x, y, uint256(r), su, pk2, sig2);
    }
    /// Phone signature over wallet.replaySafeHash(digest), wrapped for the wallet (owner index idx3).
    function sig3(uint8 kind, bytes memory body, bytes32 digest, uint256 pk) internal view returns (bytes memory) {
        return sig3x(kind, body, digest, pk, "", "");
    }
    function sig3x(uint8 kind, bytes memory body, bytes32 digest, uint256 pk, bytes memory pk2, bytes memory sig2) internal view returns (bytes memory) {
        KipurseKeySeatV3.Proof memory pr = proofOf(pk, wallet.replaySafeHash(digest), pk2, sig2);
        return abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(kind, body, pr)));
    }
    function rotateTo(uint256 cur, uint256 next) internal {
        bytes32 nh = hashOf(next, ""); uint64 e = seat3.keyEpoch();
        seat3.rotate(e, nh, proofOf(cur, seat3.rotateDigest(e, nh), "", ""));
    }
    function payBody(uint256 amount) internal view returns (bytes memory body, bytes32 digest) {
        bytes32 key = keccak256("order-1"); uint256 dline = block.timestamp + 600;
        body = abi.encode(key, shop, amount, dline);
        digest = seat3.ownerDigest(keccak256(abi.encode(seat3.APPROVAL_TYPEHASH(), address(wallet), key, shop, amount, dline)));
    }
    function valid(bytes32 digest, bytes memory sig) internal view returns (bool) { return wallet.isValidSignature(digest, sig) == 0x1626ba7e; }
    function phoneInline(KipurseTrustV5.TrustParams memory t, bytes32 n, uint256 dline, uint256 pk) internal view returns (bytes memory) {
        bytes memory sig = sig3(6, abi.encode(t, n, dline), inlineDigest(address(wallet), t, n, dline), pk);
        return abi.encodePacked(bytes4(0x4b505452), abi.encode(t, n, dline, sig));
    }
    function storedTrustSig(KipurseTrustV5.TrustParams memory t, bytes32 n, uint256 dline, uint256 pk) internal view returns (bytes memory) {
        (uint64 epoch,,,,) = t5.trustOf(address(wallet), t.merchant);
        bytes32 sh = keccak256(abi.encode(seat3.TRUST_TYPEHASH(), address(wallet), t.merchant, keccak256(bytes(t.name)), epoch,
            keccak256(abi.encodePacked(t.payees)), keccak256(abi.encodePacked(t.signers)), t.single, t.daily, t.expiry, n, dline));
        return sig3(1, abi.encode(t, n, dline), t5.ownerDigest(sh), pk);
    }
    function pay(uint256 amt, bytes memory a) internal { vm.prank(executor); adapter.payDirect(p, direct(shop, amt, ++ref), a, nf, dl()); }

    // ---------------- 1. no public key at rest ----------------
    function test_no_public_key_in_storage() public view {
        (uint256 x, uint256 y) = vm.publicKeyP256(A);
        for (uint256 slot = 0; slot < 8; slot++) {
            uint256 v = uint256(vm.load(address(seat3), bytes32(slot)));
            assertTrue(v != x && v != y, "public key coordinate found in storage");
        }
        assertEq(seat3.keyHash(), hashOf(A, ""));
    }

    // ---------------- 2. same digests as V2: a one-time pay approval through the wallet ----------------
    function test_pay_approval_valid_only_with_committed_key() public view {
        (bytes memory body, bytes32 d) = payBody(3e6);
        assertTrue(valid(d, sig3(4, body, d, A)), "committed key");
        assertFalse(valid(d, sig3(4, body, d, B)), "uncommitted key");
        assertFalse(valid(keccak256("anything else"), sig3(4, body, d, A)), "digest must match the body");
        assertEq(seat3.ownerDigest(bytes32(uint256(1))), t5.ownerDigest(bytes32(uint256(1))), "same domain as the V5.5 trust");
    }

    // ---------------- 3. rotate on use ----------------
    function test_rotate_kills_old_key_and_enables_next() public {
        (bytes memory body, bytes32 d) = payBody(3e6);
        assertTrue(valid(d, sig3(4, body, d, A)));
        uint64 e0 = seat3.keyEpoch();
        rotateTo(A, B);
        assertEq(seat3.keyEpoch(), e0 + 1);
        assertFalse(valid(d, sig3(4, body, d, A)), "used key is dead");
        assertTrue(valid(d, sig3(4, body, d, B)), "next key works");
        rotateTo(B, C);
        assertFalse(valid(d, sig3(4, body, d, B)));
        assertTrue(valid(d, sig3(4, body, d, C)));
    }
    function test_rotate_is_single_use_and_bound_to_the_epoch() public {
        bytes32 nh = hashOf(B, ""); uint64 e = seat3.keyEpoch();
        KipurseKeySeatV3.Proof memory pr = proofOf(A, seat3.rotateDigest(e, nh), "", "");
        seat3.rotate(e, nh, pr);
        vm.expectRevert(KipurseKeySeatV3.StaleEpoch.selector); seat3.rotate(e, nh, pr);            // replay
        bytes32 nh2 = hashOf(C, ""); uint64 e1 = seat3.keyEpoch();
        KipurseKeySeatV3.Proof memory old = proofOf(A, seat3.rotateDigest(e1, nh2), "", "");     // old key, right epoch
        vm.expectRevert(KipurseKeySeatV3.BadProof.selector); seat3.rotate(e1, nh2, old);
    }
    function test_rotate_rejects_wrong_signer_zero_and_same_hash() public {
        uint64 e = seat3.keyEpoch(); bytes32 nh = hashOf(B, "");
        KipurseKeySeatV3.Proof memory wrong = proofOf(B, seat3.rotateDigest(e, nh), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadProof.selector); seat3.rotate(e, nh, wrong);
        KipurseKeySeatV3.Proof memory zeroP = proofOf(A, seat3.rotateDigest(e, bytes32(0)), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadKey.selector); seat3.rotate(e, bytes32(0), zeroP);
        bytes32 same = seat3.keyHash();
        KipurseKeySeatV3.Proof memory sameP = proofOf(A, seat3.rotateDigest(e, same), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadKey.selector); seat3.rotate(e, same, sameP);
        // a rotate signature is not a pay approval and vice versa (different domains)
        (, bytes32 d) = payBody(1e6);
        KipurseKeySeatV3.Proof memory payProof = proofOf(A, wallet.replaySafeHash(d), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadProof.selector); seat3.rotate(e, nh, payProof);
    }
    function test_rotate_digest_is_bound_to_this_seat_and_chain() public {
        KipurseKeySeatV3 other = new KipurseKeySeatV3(address(0xBEEF), address(t5));
        assertTrue(other.rotateDigest(1, bytes32(uint256(7))) != seat3.rotateDigest(1, bytes32(uint256(7))));
        uint256 d1 = uint256(seat3.rotateDigest(1, bytes32(uint256(7))));
        vm.chainId(999); assertTrue(uint256(seat3.rotateDigest(1, bytes32(uint256(7)))) != d1);
    }

    // ---------------- 4. product rule: reusable grants must be stored on chain, inline ones die with the key ----------------
    function test_stored_trust_survives_rotation() public {
        KipurseTrustV5.TrustParams memory t = trustParams("coffee.example", arr(shop), none(), 2e6, 5e6, uint64(block.timestamp + 90 days));
        bytes32 n = keccak256("n1"); uint256 dline = block.timestamp + 600;
        trustC.trustBySig(address(wallet), t, n, dline, storedTrustSig(t, n, dline, A));   // one tx, anyone may submit
        rotateTo(A, B);                                                               // the phone key that signed it is gone
        uint256 s0 = token.balanceOf(shop);
        pay(1e6, ""); warpBy(1 hours); pay(1e6, "");
        assertEq(token.balanceOf(shop) - s0, 2e6, "stored trust keeps paying after rotation");
    }
    function test_inline_trust_stops_after_rotation() public {
        KipurseTrustV5.TrustParams memory t = trustParams("inline2.example", arr(shop), none(), 2e6, 5e6, uint64(block.timestamp + 90 days));
        bytes memory a = phoneInline(t, keccak256("n"), t.expiry, A);
        pay(1e6, a);                                                                  // works while A is current
        rotateTo(A, B);
        KipurseAdapterV5.Direct memory d = direct(shop, 1e6, ++ref);
        vm.prank(executor); vm.expectRevert(Approval.selector); adapter.payDirect(p, d, a, nf, dl());
    }

    // ---------------- 5. hybrid second scheme ----------------
    function test_second_scheme_both_must_pass() public {
        ToyVerifier v = new ToyVerifier(); bytes memory pk2 = hex"5eed01";
        commitKeyWith(A, pk2, v);
        (bytes memory body, bytes32 d) = payBody(2e6);
        bytes32 h = wallet.replaySafeHash(d);
        bytes memory good2 = abi.encodePacked(keccak256(abi.encode(h, pk2)));
        assertTrue(valid(d, sig3x(4, body, d, A, pk2, good2)), "P-256 + second scheme");
        assertFalse(valid(d, sig3x(4, body, d, A, pk2, hex"00")), "bad second signature");
        assertFalse(valid(d, sig3x(4, body, d, A, "", "")), "second signature missing");
        bytes memory otherPk2 = hex"5eed02";
        assertFalse(valid(d, sig3x(4, body, d, A, otherPk2, abi.encodePacked(keccak256(abi.encode(h, otherPk2))))), "pk2 not committed");
        assertFalse(valid(d, sig3x(4, body, d, B, pk2, good2)), "P-256 part still required");
        // rotate with both signatures to a next (x, y, pk2') commitment; the verifier stays
        bytes memory pk2b = hex"5eed03"; (uint256 bx, uint256 by) = vm.publicKeyP256(B); bytes32 nh = seat3.commit(bx, by, pk2b);
        uint64 e = seat3.keyEpoch(); bytes32 rd = seat3.rotateDigest(e, nh);
        seat3.rotate(e, nh, proofOf(A, rd, pk2, abi.encodePacked(keccak256(abi.encode(rd, pk2)))));
        assertTrue(valid(d, sig3x(4, body, d, B, pk2b, abi.encodePacked(keccak256(abi.encode(h, pk2b))))));
        assertEq(address(seat3.verifier2()), address(v));
    }
    function test_no_second_scheme_rejects_extra_data_and_reverting_verifier_is_invalid() public {
        (bytes memory body, bytes32 d) = payBody(2e6);
        assertFalse(valid(d, sig3x(4, body, d, A, "", hex"01")), "unexpected second signature");
        RevertingVerifier rv = new RevertingVerifier(); bytes memory pk2 = hex"01";
        commitKeyWith(B, pk2, rv);
        assertFalse(valid(d, sig3x(4, body, d, B, pk2, hex"02")), "verifier revert = invalid, not a revert");
    }

    // ---------------- 6. owner controls, canonical signatures, scope ----------------
    function test_only_wallet_sets_or_clears() public {
        bytes32 hb = hashOf(B, "");
        vm.expectRevert(KipurseKeySeatV3.OnlyWallet.selector); seat3.setKeyHash(hb, IKipurseSigVerifier(address(0)));
        vm.expectRevert(KipurseKeySeatV3.OnlyWallet.selector); seat3.clearKey();
        vm.prank(owner); vm.expectRevert(); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.setKeyHash, (bytes32(0), IKipurseSigVerifier(address(0)))));
        (bytes memory body, bytes32 d) = payBody(1e6);
        vm.prank(owner); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.clearKey, ()));
        assertFalse(valid(d, sig3(4, body, d, A)), "cleared: nothing valid");
        uint64 e = seat3.keyEpoch(); bytes32 nh = hashOf(B, "");
        KipurseKeySeatV3.Proof memory pa = proofOf(A, seat3.rotateDigest(e, nh), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadProof.selector); seat3.rotate(e, nh, pa);
        commitKey(B, "");                                                    // lost phone -> owner commits the new phone's key
        assertTrue(valid(d, sig3(4, body, d, B)));
    }
    function test_high_s_rejected() public view {
        (bytes memory body, bytes32 d) = payBody(1e6);
        KipurseKeySeatV3.Proof memory pr = proofOf(A, wallet.replaySafeHash(d), "", "");
        pr.s = P256_N - pr.s;                                                // malleable twin
        bytes memory sig = abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(uint8(4), body, pr)));
        assertFalse(valid(d, sig));
    }
    function test_off_curve_key_rejected_even_if_committed() public {
        (bytes memory body, bytes32 d) = payBody(1e6);
        bytes32 h = seat3.commit(1, 2, "");                                   // (1, 2) is not on P-256
        vm.prank(owner); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.setKeyHash, (h, IKipurseSigVerifier(address(0)))));
        KipurseKeySeatV3.Proof memory pr = KipurseKeySeatV3.Proof(1, 2, 1, 1, "", "");
        assertFalse(valid(d, abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(uint8(4), body, pr)))));
    }
    function test_unknown_kind_and_foreign_digest_rejected() public view {
        (bytes memory body, bytes32 d) = payBody(1e6);
        assertFalse(valid(d, sig3(9, body, d, A)), "unknown kind");
        bytes32 foreign = keccak256("a userop / permit / owner change");
        assertFalse(valid(foreign, sig3(4, body, foreign, A)), "only Kipurse owner structs");
    }

    // ---------------- 7. reviewer points (claude-reviewer, 2026-12-04) ----------------
    /// (3) the submitter cannot pick the next key: nextKeyHash is inside the signed digest.
    function test_submitter_cannot_change_next_key() public {
        uint64 e = seat3.keyEpoch(); bytes32 nhB = hashOf(B, ""); bytes32 nhC = hashOf(C, "");
        KipurseKeySeatV3.Proof memory forB = proofOf(A, seat3.rotateDigest(e, nhB), "", "");
        vm.expectRevert(KipurseKeySeatV3.BadProof.selector); seat3.rotate(e, nhC, forB);   // swap in another next key
        assertEq(seat3.keyHash(), hashOf(A, ""), "nothing changed");
    }
    /// (3) front-running with the same arguments only does what the phone signed; the phone's own submit then fails cleanly.
    function test_front_run_is_harmless() public {
        uint64 e = seat3.keyEpoch(); bytes32 nhB = hashOf(B, "");
        KipurseKeySeatV3.Proof memory pr = proofOf(A, seat3.rotateDigest(e, nhB), "", "");
        vm.prank(address(0xF00D)); seat3.rotate(e, nhB, pr);                               // a stranger copies the tx
        assertEq(seat3.keyHash(), nhB, "the phone's chosen next key");
        vm.expectRevert(KipurseKeySeatV3.StaleEpoch.selector); seat3.rotate(e, nhB, pr);    // the gateway's copy: StaleEpoch, no harm
    }
    /// (5) the second slot only ADDS a requirement: even an always-true verifier cannot replace the phone's P-256 signature,
    /// and only the wallet (owner in the Coinbase popup) can set it.
    function test_verifier_cannot_bypass_phone_key() public {
        AlwaysTrueVerifier v = new AlwaysTrueVerifier(); bytes memory pk2 = hex"01";
        bytes32 hA = hashOf(A, pk2);
        vm.prank(address(0xBAD)); vm.expectRevert(KipurseKeySeatV3.OnlyWallet.selector);
        seat3.setKeyHash(hA, v);
        commitKeyWith(A, pk2, v);
        (bytes memory body, bytes32 d) = payBody(1e6);
        assertTrue(valid(d, sig3x(4, body, d, A, pk2, hex"")), "A + (trivial) second scheme");
        assertFalse(valid(d, sig3x(4, body, d, B, pk2, hex"")), "always-true verifier, wrong phone key: still invalid");
        KipurseKeySeatV3.Proof memory pr = proofOf(A, wallet.replaySafeHash(d), pk2, hex"");
        pr.r = pr.r ^ 1;                                                                    // broken P-256 signature
        assertFalse(valid(d, abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(uint8(4), body, pr)))));
    }
}

/// (4) V2 and V3 sign the SAME digests: one wallet with both seats as owners; the same pay approval and the same inline trust
/// validate through either seat, and the V5.5 adapter pays with a V3-signed inline trust exactly as with a V2-signed one.
contract KipurseKeySeatV2V3SameDigestTest is V55Base {
    uint256 constant PK = 0xA11CE0FF1CE;
    KipurseKeySeatV3 seat3; uint256 idx3; address shop = address(0x5409); uint256 ref;
    function setUp() public override {
        super.setUp();
        useSeatWallet(); seatSetKey(PK);                                       // production V5.5 layout [owner, seatV2, SPM]
        p = grant(9, 30, pol(address(registry), TERM));
        seat3 = new KipurseKeySeatV3(address(wallet), address(t5));
        vm.prank(owner); wallet.addOwnerAddress(address(seat3)); idx3 = wallet.nextOwnerIndex() - 1;
        (uint256 x, uint256 y) = vm.publicKeyP256(PK); bytes32 h = seat3.commit(x, y, "");
        vm.prank(owner); wallet.execute(address(seat3), 0, abi.encodeCall(KipurseKeySeatV3.setKeyHash, (h, IKipurseSigVerifier(address(0)))));
    }
    function v3sig(uint8 kind, bytes memory body, bytes32 digest) internal view returns (bytes memory) {
        (uint256 x, uint256 y) = vm.publicKeyP256(PK);
        (bytes32 r, bytes32 s) = vm.signP256(PK, wallet.replaySafeHash(digest));
        uint256 su = uint256(s); if (su > P256_N / 2) su = P256_N - su;
        return abi.encode(CoinbaseSmartWallet.SignatureWrapper(idx3, abi.encode(kind, body, KipurseKeySeatV3.Proof(x, y, uint256(r), su, "", ""))));
    }
    function test_same_pay_digest_both_seats() public view {
        bytes32 key = keccak256("o"); uint256 dline = block.timestamp + 600; address payee = address(0x777);
        bytes memory body = abi.encode(key, payee, uint256(3e6), dline);
        bytes32 sh = keccak256(abi.encode(seat.APPROVAL_TYPEHASH(), address(wallet), key, payee, uint256(3e6), dline));
        assertEq(seat.structHashOf(4, body), seat3.structHashOf(4, body));
        assertEq(seat.ownerDigest(sh), seat3.ownerDigest(sh));
        bytes32 d = seat.ownerDigest(sh);
        assertEq(wallet.isValidSignature(d, seatSig(4, body, d, PK)), bytes4(0x1626ba7e), "V2");
        assertEq(wallet.isValidSignature(d, v3sig(4, body, d)), bytes4(0x1626ba7e), "V3");
    }
    function test_same_inline_trust_pays_through_either_seat() public {
        KipurseTrustV5.TrustParams memory t = trustParams("coffee.example", arr(shop), none(), 2e6, 5e6, uint64(block.timestamp + 90 days));
        bytes32 n = keccak256("n"); uint256 dline = t.expiry; bytes32 d = inlineDigest(address(wallet), t, n, dline);
        assertEq(seat.structHashOf(6, abi.encode(t, n, dline)), seat3.structHashOf(6, abi.encode(t, n, dline)));
        bytes memory a2 = abi.encodePacked(bytes4(0x4b505452), abi.encode(t, n, dline, seatSig(6, abi.encode(t, n, dline), d, PK)));
        bytes memory a3 = abi.encodePacked(bytes4(0x4b505452), abi.encode(t, n, dline, v3sig(6, abi.encode(t, n, dline), d)));
        uint256 s0 = token.balanceOf(shop);
        vm.prank(executor); adapter.payDirect(p, direct(shop, 1e6, ++ref), a2, nf, dl());
        vm.prank(executor); adapter.payDirect(p, direct(shop, 1e6, ++ref), a3, nf, dl());
        assertEq(token.balanceOf(shop) - s0, 2e6);
    }
}
