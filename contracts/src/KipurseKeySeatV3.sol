// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;

import {FCL_ecdsa} from "FreshCryptoLib/FCL_ecdsa.sol";
import {FCL_Elliptic_ZZ} from "FreshCryptoLib/FCL_elliptic.sol";
import {ICbswReplaySafe} from "./KipursePhoneApproverV4.sol";
import {IKipurseSigVerifier} from "./IKipurseSigVerifier.sol";

/// Same read-only view of the V5.5 trust contract as KipurseKeySeatV2 (adapter once, merchant trust epoch per signature).
interface IKipurseTrustV55EpochV3 {
    function core() external view returns (address);
    function trustOf(address account, bytes32 merchant) external view returns (uint64 epoch, uint64 expiry, bool active, uint160 single, uint160 daily);
}

/// Kipurse FACE ID KEY SEAT V3 (handbook §6#282; NOT audited). Same job and the same digests as KipurseKeySeatV2, plus:
///
///  1. NO PUBLIC KEY ON CHAIN AT REST. The seat stores only `keyHash` = commit(x, y, pk2): a hash of the phone's P-256 public
///     key (and of the optional second-scheme key). The public key is revealed only inside a signature, and only for that use.
///  2. ONE KEY PER USE. Every Face ID approval also signs Rotate(seat, epoch, nextKeyHash). Anyone (normally the gateway, in the
///     same batch as the payment or right after it) calls rotate(); the used key stops working at once and the next key, still
///     hidden, takes over. A key's public half is therefore public only between its use and its rotation (seconds on Base),
///     so a future quantum computer has no standing public key to attack.
///  3. A SECOND SIGNATURE SLOT (hybrid). The wallet may set `verifier2` (IKipurseSigVerifier: a hash-based one-time signature
///     today, ML-DSA / Falcon once Base has a precompile). When set, every signature must carry a valid second signature over
///     the same digest by the committed second key; P-256 AND the second scheme must both pass. Swapping schemes later is one
///     owner call (setKeyHash with a new verifier), not a new wallet.
///
/// Who can do what:
///  - The WALLET (the owner confirming in the Coinbase popup): setKeyHash (first key, new phone, new scheme) and clearKey.
///  - Anyone holding a valid current-key signature over Rotate: rotate() to the committed next key (single use: the epoch is
///    inside the signed message). Someone who stole the current key could rotate to a key of their own; the owner then resets
///    with setKeyHash, and what a stolen phone key can do is bounded by the on-chain limits anyway (THREAT_MODEL).
///  - isValidSignature only answers for the six Kipurse owner structs of THIS wallet on the fixed V5.5 adapter (exactly as V2),
///    so a UserOp, permit, spend permission or owner change can never be signed by the phone key.
///
/// Signature data (wallet SignatureWrapper.signatureData): abi.encode(uint8 kind, bytes body, Proof proof).
/// Address: CREATE2 via 0x4e59b44847b379578588920cA78FbF26c0B4956C, salt keccak256("kipurse-key-seat-v3"),
/// initcode = creationCode ‖ abi.encode(wallet, trustV55). The wallet adds it as an owner (addOwnerAddress) and calls setKeyHash.
contract KipurseKeySeatV3 {
    uint8 public constant KIND_TRUST = 1;
    uint8 public constant KIND_UNTRUST = 2;
    uint8 public constant KIND_DENY_SIGNER = 3;
    uint8 public constant KIND_PAY = 4;
    uint8 public constant KIND_SIGNER_TRUST = 5;
    uint8 public constant KIND_INLINE_TRUST = 6;
    bytes32 public constant APPROVAL_TYPEHASH =
        keccak256("OwnerApproval(address account,bytes32 purchaseKey,address payee,uint256 amount,uint256 deadline)");
    bytes32 public constant TRUST_TYPEHASH = keccak256(
        "OwnerTrust(address account,bytes32 merchant,string name,uint64 epoch,address[] payees,address[] signers,uint160 single,uint160 daily,uint64 expiry,bytes32 nonce,uint256 deadline)");
    bytes32 public constant INLINE_TRUST_TYPEHASH = keccak256(
        "OwnerInlineTrust(address account,bytes32 merchant,string name,uint64 epoch,address[] payees,address[] signers,uint160 single,uint160 daily,uint64 expiry,bytes32 nonce,uint256 deadline)");
    bytes32 public constant UNTRUST_TYPEHASH = keccak256("OwnerUntrust(address account,bytes32 merchant,bytes32 nonce,uint256 deadline)");
    bytes32 public constant DENY_SIGNER_TYPEHASH = keccak256("OwnerDenySigner(address account,address signer,bytes32 nonce,uint256 deadline)");
    bytes32 public constant SIGNER_TRUST_TYPEHASH = keccak256(
        "OwnerSignerTrust(address account,bytes32 merchant,string name,uint64 epoch,address[] signers,uint160 single,uint160 daily,uint64 expiry,bytes32 nonce,uint256 deadline)");
    /// Rotate(address seat,uint64 epoch,bytes32 nextKeyHash) in the seat's own domain ("Kipurse Key Seat", "3", chainId, seat).
    bytes32 public constant ROTATE_TYPEHASH = keccak256("Rotate(address seat,uint64 epoch,bytes32 nextKeyHash)");
    bytes32 internal constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    /// Domain-separates the key commitment from every other hash.
    bytes32 public constant COMMIT_TAG = keccak256("kipurse-key-seat-v3:key");
    uint256 internal constant N = FCL_Elliptic_ZZ.n;
    uint256 internal constant HALF_N = FCL_Elliptic_ZZ.n / 2;
    struct SignerTrust { bytes32 merchant; string name; address[] signers; uint160 single; uint160 daily; uint64 expiry; }
    struct TrustParams { bytes32 merchant; string name; address[] payees; address[] signers; uint160 single; uint160 daily; uint64 expiry; }
    /// The revealed key and its signatures. pk2 / sig2 are empty unless a second scheme is set.
    struct Proof { uint256 x; uint256 y; uint256 r; uint256 s; bytes pk2; bytes sig2; }

    address public immutable wallet;
    IKipurseTrustV55EpochV3 public immutable trust;
    address public immutable adapter;
    /// commit(x, y, pk2) of the CURRENT key; 0 = Face ID off (nothing is valid).
    bytes32 public keyHash;
    /// Second-scheme verifier (0 = P-256 only). Set only by the wallet, together with a key commitment.
    IKipurseSigVerifier public verifier2;
    /// Counts every key change (setKeyHash, rotate, clearKey). Rotate messages are bound to it, so each is single use.
    uint64 public keyEpoch;

    event KeyCommitted(uint64 indexed epoch, bytes32 keyHash, address verifier2);
    event KeyRotated(uint64 indexed epoch, bytes32 keyHash);
    event KeyCleared(uint64 indexed epoch);
    error OnlyWallet();
    error BadKey();
    error BadProof();
    error StaleEpoch();

    constructor(address wallet_, address trust_) {
        require(wallet_ != address(0) && trust_ != address(0), "args");
        wallet = wallet_;
        trust = IKipurseTrustV55EpochV3(trust_);
        adapter = IKipurseTrustV55EpochV3(trust_).core();
        require(adapter != address(0), "core");
    }

    modifier onlyWallet() { if (msg.sender != wallet) revert OnlyWallet(); _; }

    /// @notice The commitment the phone publishes for a key: never the key itself.
    function commit(uint256 x, uint256 y, bytes memory pk2) public pure returns (bytes32) {
        return keccak256(abi.encode(COMMIT_TAG, x, y, keccak256(pk2)));
    }

    /// First key, new phone, reinstall, or a new second scheme. Only the wallet (owner confirms wallet.execute(seat, setKeyHash)).
    function setKeyHash(bytes32 h, IKipurseSigVerifier v2) external onlyWallet {
        if (h == bytes32(0) || h == keyHash) revert BadKey();
        keyHash = h; verifier2 = v2;
        emit KeyCommitted(++keyEpoch, h, address(v2));
    }

    /// Face ID off / phone lost: nothing is valid any more.
    function clearKey() external onlyWallet { keyHash = bytes32(0); emit KeyCleared(++keyEpoch); }

    /// @notice EIP-712 digest the phone signs to hand over to its next key.
    function rotateDigest(uint64 epoch, bytes32 nextKeyHash) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01",
            keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("Kipurse Key Seat"), keccak256("3"), block.chainid, address(this))),
            keccak256(abi.encode(ROTATE_TYPEHASH, address(this), epoch, nextKeyHash))));
    }

    /// Replace the current key by the committed next one. Anyone may submit; the current key must have signed it for THIS epoch.
    function rotate(uint64 epoch, bytes32 nextKeyHash, Proof calldata proof) external {
        if (epoch != keyEpoch) revert StaleEpoch();
        if (nextKeyHash == bytes32(0) || nextKeyHash == keyHash) revert BadKey();
        if (!_check(rotateDigest(epoch, nextKeyHash), proof)) revert BadProof();
        keyHash = nextKeyHash;
        emit KeyRotated(++keyEpoch, nextKeyHash);
    }

    /// data = abi.encode(uint8 kind, bytes body, Proof proof). Same digests as V2; the key is checked against the commitment.
    function isValidSignature(bytes32 hash, bytes calldata data) external view returns (bytes4) {
        (uint8 kind, bytes memory body, Proof memory proof) = abi.decode(data, (uint8, bytes, Proof));
        bytes32 sh = structHashOf(kind, body);
        if (sh == bytes32(0)) return 0xffffffff;
        if (hash != ICbswReplaySafe(wallet).replaySafeHash(ownerDigest(sh))) return 0xffffffff;
        return _check(hash, proof) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    /// @notice EIP-712 digest of a Kipurse owner struct (domain "Kipurse Owner" / "5" / chainId / ADAPTER), as in V2.
    function ownerDigest(bytes32 structHash) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01",
            keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("Kipurse Owner"), keccak256("5"), block.chainid, adapter)), structHash));
    }

    /// The Kipurse struct hash for an allowed action (0 if not allowed). Identical to KipurseKeySeatV2.structHashOf.
    function structHashOf(uint8 kind, bytes memory body) public view returns (bytes32) {
        if (kind == KIND_TRUST || kind == KIND_INLINE_TRUST) {
            (TrustParams memory t, bytes32 nonce, uint256 deadline) = abi.decode(body, (TrustParams, bytes32, uint256));
            (uint64 epoch,,,,) = trust.trustOf(wallet, t.merchant);
            bytes32 th = kind == KIND_TRUST ? TRUST_TYPEHASH : INLINE_TRUST_TYPEHASH;
            return keccak256(abi.encode(th, wallet, t.merchant, keccak256(bytes(t.name)), epoch,
                keccak256(abi.encodePacked(t.payees)), keccak256(abi.encodePacked(t.signers)), t.single, t.daily, t.expiry, nonce, deadline));
        }
        if (kind == KIND_UNTRUST) {
            (bytes32 merchant, bytes32 nonce, uint256 deadline) = abi.decode(body, (bytes32, bytes32, uint256));
            return keccak256(abi.encode(UNTRUST_TYPEHASH, wallet, merchant, nonce, deadline));
        }
        if (kind == KIND_DENY_SIGNER) {
            (address signer, bytes32 nonce, uint256 deadline) = abi.decode(body, (address, bytes32, uint256));
            return keccak256(abi.encode(DENY_SIGNER_TYPEHASH, wallet, signer, nonce, deadline));
        }
        if (kind == KIND_PAY) {
            (bytes32 key, address payee, uint256 amount, uint256 deadline) = abi.decode(body, (bytes32, address, uint256, uint256));
            if (key == bytes32(0) || payee == address(0) || payee == wallet || amount == 0 || block.timestamp >= deadline) return bytes32(0);
            return keccak256(abi.encode(APPROVAL_TYPEHASH, wallet, key, payee, amount, deadline));
        }
        if (kind == KIND_SIGNER_TRUST) {
            (SignerTrust memory t, bytes32 nonce, uint256 deadline) = abi.decode(body, (SignerTrust, bytes32, uint256));
            (uint64 epoch,,,,) = trust.trustOf(wallet, t.merchant);
            return keccak256(abi.encode(SIGNER_TRUST_TYPEHASH, wallet, t.merchant, keccak256(bytes(t.name)), epoch,
                keccak256(abi.encodePacked(t.signers)), t.single, t.daily, t.expiry, nonce, deadline));
        }
        return bytes32(0);
    }

    /// The revealed key matches the commitment, is a valid P-256 point, signed `h` (canonical low-s), and, when a second
    /// scheme is set, the second key signed `h` too. Any failure = false (never reverts on bad input).
    function _check(bytes32 h, Proof memory p) internal view returns (bool) {
        bytes32 kh = keyHash;
        if (kh == bytes32(0)) return false;
        if (commit(p.x, p.y, p.pk2) != kh) return false;
        if (p.x == 0 || p.y == 0 || !FCL_Elliptic_ZZ.ecAff_isOnCurve(p.x, p.y)) return false;
        if (p.r == 0 || p.r >= N || p.s == 0 || p.s > HALF_N) return false;
        if (!_p256(h, p.r, p.s, p.x, p.y)) return false;
        IKipurseSigVerifier v = verifier2;
        if (address(v) == address(0)) return p.pk2.length == 0 && p.sig2.length == 0;
        try v.verify(h, p.pk2, p.sig2) returns (bool ok) { return ok; } catch { return false; }
    }

    function _p256(bytes32 h, uint256 r, uint256 s, uint256 x, uint256 y) internal view returns (bool) {
        (bool ok, bytes memory ret) = address(0x100).staticcall(abi.encode(h, r, s, x, y)); // RIP-7212 (Base)
        if (ok && ret.length == 32) return abi.decode(ret, (uint256)) == 1;
        return FCL_ecdsa.ecdsa_verify(h, r, s, x, y);
    }
}
