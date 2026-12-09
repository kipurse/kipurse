// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;

/// A second, independent signature scheme for the Kipurse phone key seat (handbook §6#282). Plugged in later without a new
/// wallet: a hash-based one-time signature verifier, or an ML-DSA / Falcon verifier once Base has a precompile. The seat asks
/// it only after the P-256 signature already passed, and BOTH must pass (hybrid: secure while either scheme holds).
interface IKipurseSigVerifier {
    /// @param digest  the exact 32-byte digest the phone signed (the same one the P-256 signature covers)
    /// @param pubKey  the scheme's public key; the seat has already checked it against the on-chain key commitment
    /// @param sig     the scheme's signature
    /// @return ok     true only for a valid signature by pubKey over digest
    function verify(bytes32 digest, bytes calldata pubKey, bytes calldata sig) external view returns (bool ok);
}
