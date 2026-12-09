// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import {ECDSA} from "openzeppelin-contracts/contracts/utils/cryptography/ECDSA.sol";
import {Clones} from "openzeppelin-contracts/contracts/proxy/Clones.sol";
import {PackedUserOperation} from "./KipurseAdapterV5.sol";

interface IRelayV56 {
    function exec(address wallet, uint8 kind, bytes calldata args, uint256 fee, uint256 nonce, uint256 deadline, address signer, bytes calldata sig) external;
    function home(address wallet) external view returns (address);
}
interface IUSDCMin { function transfer(address to, uint256 v) external returns (bool); function balanceOf(address a) external view returns (uint256); }

/// Kipurse owner ops account V1 (t1515u, handbook §6#226; development only, NOT audited, NOT deployed).
/// One EIP-1167 clone per Kipurse wallet, at an address that depends ONLY on that wallet (KipurseOwnerOpsFactoryV1). An ERC-4337
/// v0.7 account whose gas is paid in the USER's own USDC through the Circle Paymaster (allowlisted; Kipurse never pays gas):
///  - validation: EntryPoint only, no ETH, Circle paymaster, callData is run / sweep, the op is signed by this account's
///    submitter key (Kipurse server key: it can only SUBMIT; every wallet action still needs the owner's signature, checked by the
///    relay at execution), and at most DAILY_N ops per UTC day: nonce key = day number, sequence < DAILY_N, and the op is valid only
///    inside that day (validAfter / validUntil, enforced by the EntryPoint; no TIMESTAMP opcode, only this account's own storage);
///  - it can only call the relay for its own wallet and send USDC to the
///    wallet or (relay only) to the wallet's bound home. It can never send USDC anywhere else.
contract KipurseOwnerOpsAccountV1 {
    error NotEntryPoint(); error NotRelay(); error NotFactory(); error Inited(); error Target(); error NoEth(); error WrongWallet(); error BadTo();
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes32 internal constant PERMIT_TYPEHASH = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    uint256 internal constant SIG_FAILED = 1;

    address public immutable ENTRYPOINT;
    address public immutable PAYMASTER;    // Circle Paymaster v0.7
    address public immutable PAYMASTER2;   // optional second (0 = none)
    IUSDCMin public immutable USDC;
    bytes32 internal immutable USDC_DOMAIN;
    IRelayV56 public immutable RELAY;
    uint256 public immutable MAX_GAS_PER_OP;
    uint256 public immutable DAILY_N;
    uint256 public immutable KEEP;

    address public wallet;
    address public submitter;

    event SubmitterSet(address indexed submitter);
    event PaidOut(address indexed to, uint256 amount);

    constructor(address entryPoint_, address paymaster_, address paymaster2_, address usdc_, bytes32 usdcDomain_, address relay_,
        uint256 maxGasPerOp_, uint256 dailyN_, uint256 keep_)
    {
        ENTRYPOINT = entryPoint_; PAYMASTER = paymaster_; PAYMASTER2 = paymaster2_; USDC = IUSDCMin(usdc_); USDC_DOMAIN = usdcDomain_;
        RELAY = IRelayV56(relay_);
        MAX_GAS_PER_OP = maxGasPerOp_; DAILY_N = dailyN_; KEEP = keep_;
        wallet = address(1);   // the implementation itself is never usable
    }

    /// @notice Once. KipurseOwnerOpsFactoryV1.create clones and calls this in the same call, so nobody can initialise a clone first.
    function init(address wallet_, address submitter_) external {
        if (wallet != address(0) || wallet_ == address(0)) revert Inited();
        wallet = wallet_; submitter = submitter_;
        emit SubmitterSet(submitter_);
    }

    // ---------------- ERC-4337 v0.7 ----------------
    function validateUserOp(PackedUserOperation calldata op, bytes32 userOpHash, uint256 missingAccountFunds) external returns (uint256) {
        if (msg.sender != ENTRYPOINT) revert NotEntryPoint();
        if (missingAccountFunds != 0) revert NoEth();
        if (op.paymasterAndData.length < 20 || !_isPaymaster(address(bytes20(op.paymasterAndData[:20])))) revert Target();
        bytes4 s = op.callData.length >= 4 ? bytes4(op.callData[:4]) : bytes4(0);
        if (s != this.run.selector && s != this.sweep.selector) revert Target();
        uint256 day = op.nonce >> 64;                 // nonce key = UTC day number
        uint256 seq = uint64(op.nonce);
        (address r, ECDSA.RecoverError e,) = ECDSA.tryRecover(_ethSigned(userOpHash), op.signature);
        bool ok = e == ECDSA.RecoverError.NoError && r != address(0) && r == submitter && seq < DAILY_N && day < type(uint48).max / 86400;
        uint256 validAfter = day * 86400; uint256 validUntil = (day + 1) * 86400 - 1;
        return (ok ? 0 : SIG_FAILED) | (validUntil << 160) | (validAfter << 208);
    }

    /// @notice EntryPoint only: one relay call for THIS account's wallet.
    function run(bytes calldata relayCall) external {
        if (msg.sender != ENTRYPOINT) revert NotEntryPoint();
        if (relayCall.length < 36 || bytes4(relayCall[:4]) != IRelayV56.exec.selector) revert Target();
        if (abi.decode(relayCall[4:36], (address)) != wallet) revert WrongWallet();
        (bool ok, bytes memory ret) = address(RELAY).call(relayCall);
        if (!ok) assembly { revert(add(ret, 32), mload(ret)) }
    }

    /* t1520 (handbook §6#226 续): open() removed. Opening is done by the owner's own Base Account batch after the server's Coinbase
       verification check; the ops account must never be able to open a wallet on a submitter signature alone. */
    /// @notice Anyone: move what is above KEEP back into the wallet (only ever to the wallet).
    function sweep() external {
        if (wallet.code.length == 0) revert WrongWallet();
        uint256 b = USDC.balanceOf(address(this));
        if (b > KEEP) require(USDC.transfer(wallet, b - KEEP));
    }

    /// @notice Relay only, during a "withdraw everything": send this account's whole balance to the wallet's bound home.
    function payOut(address to) external {
        if (msg.sender != address(RELAY)) revert NotRelay();
        if (to == address(0) || to != RELAY.home(wallet)) revert BadTo();
        uint256 b = USDC.balanceOf(address(this));
        if (b != 0) require(USDC.transfer(to, b));
        emit PaidOut(to, b);
    }

    /// @notice Relay (owner-signed SetSubmitter) or the wallet itself (the owner's own self-paid transaction, the way back when the
    ///  submitter key is lost; grok #70 M-1): rotate the submitter key. Never to zero.
    function setSubmitter(address s) external {
        if (msg.sender != address(RELAY) && msg.sender != wallet) revert NotRelay();
        if (s == address(0)) revert BadTo();
        submitter = s;
        emit SubmitterSet(s);
    }

    /// @notice ERC-1271 for the Circle permit only: allowlisted paymaster spender, value <= MAX_GAS_PER_OP, signed by the submitter.
    ///  Reads only this account's own storage (ERC-7562: it runs inside the paymaster's validation).
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (signature.length < 192) return bytes4(0xffffffff);
        (address sp, uint256 v, uint256 n, uint256 deadline, bytes memory sig) = abi.decode(signature, (address, uint256, uint256, uint256, bytes));
        if (!_isPaymaster(sp) || v > MAX_GAS_PER_OP) return bytes4(0xffffffff);
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", USDC_DOMAIN, keccak256(abi.encode(PERMIT_TYPEHASH, address(this), sp, v, n, deadline))));
        if (d != hash) return bytes4(0xffffffff);
        (address r, ECDSA.RecoverError e,) = ECDSA.tryRecover(hash, sig);
        return e == ECDSA.RecoverError.NoError && r != address(0) && r == submitter ? MAGIC : bytes4(0xffffffff);
    }

    function _isPaymaster(address a) internal view returns (bool) { return a != address(0) && (a == PAYMASTER || a == PAYMASTER2); }
    function _ethSigned(bytes32 h) internal pure returns (bytes32) { return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)); }
}

/// Clones KipurseOwnerOpsAccountV1 at an address that depends only on the wallet (CREATE2 salt = wallet), initialised in the same call.
contract KipurseOwnerOpsFactoryV1 {
    address public immutable implementation;
    address public immutable defaultSubmitter;
    event Created(address indexed wallet, address account);
    constructor(address implementation_, address defaultSubmitter_) { implementation = implementation_; defaultSubmitter = defaultSubmitter_; }
    function predict(address wallet) public view returns (address) {
        return Clones.predictDeterministicAddress(implementation, bytes32(uint256(uint160(wallet))), address(this));
    }
    /// @notice Anyone (also as a userOp initCode): create the ops account of `wallet` (idempotent).
    function create(address wallet) external returns (address a) {
        a = predict(wallet);
        if (a.code.length != 0) return a;
        a = Clones.cloneDeterministic(implementation, bytes32(uint256(uint160(wallet))));
        KipurseOwnerOpsAccountV1(a).init(wallet, defaultSubmitter);
        emit Created(wallet, a);
    }
}
