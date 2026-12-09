// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
import {SignatureChecker} from "openzeppelin-contracts/contracts/utils/cryptography/SignatureChecker.sol";
import {ISpendPermissionManager} from "./ISpendPermissionManager.sol";

interface IKipurseWalletV56 {
    function execute(address target, uint256 value, bytes calldata data) external payable;
    function isOwnerAddress(address account) external view returns (bool);
}
interface IKipurseOpsFactoryV56 { function predict(address wallet) external view returns (address); }
interface IKipurseOpsAccountV56 { function setSubmitter(address s) external; function payOut(address to) external; }
interface IKipurseTrustV55Pause { function setPaused(bool v) external; }
interface IKipurseAdapterV55Register { function registerPermission(ISpendPermissionManager.SpendPermission calldata p) external returns (address); }
interface ISPMWrite {
    function approve(ISpendPermissionManager.SpendPermission calldata p) external returns (bool);
    function revoke(ISpendPermissionManager.SpendPermission calldata p) external;
    function getHash(ISpendPermissionManager.SpendPermission memory p) external view returns (bytes32);
}
interface IKeySeatV2 { function wallet() external view returns (address); function setKey(uint256 x, uint256 y) external; function clearKey() external; }
interface IERC20Min { function transfer(address to, uint256 v) external returns (bool); function balanceOf(address a) external view returns (uint256); }

/// Kipurse owner relay V1 (t1515u, handbook §6#226; development only, NOT audited, NOT deployed).
/// One shared contract that is added as an OWNER of each Kipurse wallet (Coinbase Smart Wallet, EntryPoint v0.6). It lets the wallet's
/// real owner (the Base Account, or the phone approver) authorise a small fixed set of owner actions by SIGNING readable EIP-712 data,
/// while the transaction itself is sent and paid by that wallet's own ops account (ERC-4337 v0.7, gas in the user's own USDC through
/// the Circle Paymaster). Kipurse never fronts gas. Rules:
///  - only the wallet's own ops account (deterministic, opsAccountOf) may call exec: nobody else can spend the user's USDC on gas;
///  - the owner's signature is verified HERE, at execution (EOA / ERC-1271, incl. the nested Base Account): every action needs one;
///  - no generic execute: only the kinds below, each with every amount and address inside the signed struct;
///  - a withdrawal can only go to home[wallet] (the owner's own Base Account, set once by the wallet itself or at opening);
///  - every action carries a fee leg wallet -> its ops account, signed by the owner, capped per kind (the ops account pays Circle).
contract KipurseOwnerRelayV1 {
    error NotOpsAccount(); error NotBound(); error AlreadyBound(); error BadHome(); error Expired(); error NonceUsed();
    error BadSigner(); error BadSignature(); error FeeTooHigh(); error BadKind(); error BadPermission(); error BadApprover(); error Low();

    uint8 public constant WITHDRAW = 1;
    uint8 public constant SET_PAUSED = 2;
    uint8 public constant REGISTER_PERMISSION = 3;
    uint8 public constant SET_PHONE_KEY = 4;
    uint8 public constant SET_SUBMITTER = 5;
    uint256 public constant CAP_WITHDRAW = 250_000;   // 0.25 USDC
    uint256 public constant CAP_OTHER = 50_000;       // 0.05 USDC

    bytes32 public constant WITHDRAW_TYPEHASH = keccak256("Withdraw(address wallet,address to,uint256 amount,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 public constant SET_PAUSED_TYPEHASH = keccak256("SetPaused(address wallet,bool paused,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 public constant REGISTER_TYPEHASH = keccak256("RegisterPermission(address wallet,bytes32 permissionHash,bytes32 revokeHash,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 public constant SET_PHONE_TYPEHASH = keccak256("SetPhoneKey(address wallet,address seat,uint256 x,uint256 y,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 public constant SET_SUBMITTER_TYPEHASH = keccak256("SetSubmitter(address wallet,address submitter,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 internal constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    IERC20Min public immutable USDC;
    address public immutable SPM;
    address public immutable TRUST;
    address public immutable ADAPTER;
    IKipurseOpsFactoryV56 public immutable OPS_FACTORY;

    mapping(address wallet => address) public home;
    mapping(address wallet => mapping(uint256 nonce => bool)) public used;

    event Bound(address indexed wallet, address indexed home, address opsAccount);
    event Executed(address indexed wallet, uint8 indexed kind, uint256 nonce, address signer, uint256 fee);
    event Withdrawn(address indexed wallet, address indexed to, uint256 amount);

    constructor(address usdc, address spm, address trust, address adapter, address opsFactory) {
        USDC = IERC20Min(usdc); SPM = spm; TRUST = trust; ADAPTER = adapter; OPS_FACTORY = IKipurseOpsFactoryV56(opsFactory);
    }

    function opsAccountOf(address wallet) public view returns (address) { return OPS_FACTORY.predict(wallet); }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("KipurseOwnerRelay"), keccak256("1"), block.chainid, address(this)));
    }

    /// @notice Set the withdrawal destination ONCE: by the wallet itself (owner's own transaction), or by its ops account while opening
    ///  a new wallet. `home_` must already be an owner of the wallet and must not be this relay or the SPM. Changing it later: wallet only.
    function bind(address wallet, address home_) external {
        bool byWallet = msg.sender == wallet;
        if (!byWallet && msg.sender != opsAccountOf(wallet)) revert NotOpsAccount();
        if (home[wallet] != address(0) && !byWallet) revert AlreadyBound();
        if (home_ == address(0) || home_ == address(this) || home_ == SPM || !IKipurseWalletV56(wallet).isOwnerAddress(home_)) revert BadHome();
        home[wallet] = home_;
        emit Bound(wallet, home_, opsAccountOf(wallet));
    }

    /// @notice The EIP-712 digest the owner signs for one action (args = the kind's ABI-encoded arguments).
    function digest(address wallet, uint8 kind, bytes calldata args, uint256 fee, uint256 nonce, uint256 deadline) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), _structHash(wallet, kind, args, fee, nonce, deadline)));
    }

    /// @notice Ops account only: run one owner-signed action on `wallet`, then pay `fee` USDC from the wallet to its ops account.
    function exec(address wallet, uint8 kind, bytes calldata args, uint256 fee, uint256 nonce, uint256 deadline, address signer, bytes calldata sig) external {
        address ops = opsAccountOf(wallet);
        if (msg.sender != ops) revert NotOpsAccount();
        address to = home[wallet];
        if (to == address(0)) revert NotBound();
        if (block.timestamp > deadline) revert Expired();
        if (used[wallet][nonce]) revert NonceUsed();
        used[wallet][nonce] = true;
        if (signer == address(this) || signer == SPM || signer == ops || !IKipurseWalletV56(wallet).isOwnerAddress(signer)) revert BadSigner();
        if (!SignatureChecker.isValidSignatureNow(signer, digest(wallet, kind, args, fee, nonce, deadline), sig)) revert BadSignature();
        if (fee > (kind == WITHDRAW ? CAP_WITHDRAW : CAP_OTHER)) revert FeeTooHigh();
        IKipurseWalletV56 w = IKipurseWalletV56(wallet);
        if (kind == WITHDRAW) {
            uint256 amount = abi.decode(args, (uint256));
            if (amount == type(uint256).max) { uint256 b = USDC.balanceOf(wallet); if (b <= fee) revert Low(); amount = b - fee; }
            w.execute(address(USDC), 0, abi.encodeCall(IERC20Min.transfer, (to, amount)));
            emit Withdrawn(wallet, to, amount);
        } else if (kind == SET_PAUSED) {
            bool p = abi.decode(args, (bool));
            w.execute(TRUST, 0, abi.encodeCall(IKipurseTrustV55Pause.setPaused, (p)));
        } else if (kind == REGISTER_PERMISSION) {
            (ISpendPermissionManager.SpendPermission memory p, ISpendPermissionManager.SpendPermission memory old, bool revokeOld) =
                abi.decode(args, (ISpendPermissionManager.SpendPermission, ISpendPermissionManager.SpendPermission, bool));
            if (p.account != wallet || (revokeOld && old.account != wallet)) revert BadPermission();
            if (revokeOld) w.execute(SPM, 0, abi.encodeCall(ISPMWrite.revoke, (old)));
            w.execute(SPM, 0, abi.encodeCall(ISPMWrite.approve, (p)));
            w.execute(ADAPTER, 0, abi.encodeCall(IKipurseAdapterV55Register.registerPermission, (p)));
        } else if (kind == SET_PHONE_KEY) {
            /* t1521: the phone key lives in the wallet's V5.5 Face ID key seat (KipurseKeySeatV2, supports kind 6 inline trust). The relay never
               deploys or adds an approver: it only asks the wallet to rotate (setKey) or clear (x = y = 0) the key of a seat that already is
               an owner of this wallet and was built for this wallet. */
            (address seat, uint256 px, uint256 py) = abi.decode(args, (address, uint256, uint256));
            if (seat.code.length == 0 || !w.isOwnerAddress(seat) || IKeySeatV2(seat).wallet() != wallet) revert BadApprover();
            if (px == 0 && py == 0) w.execute(seat, 0, abi.encodeCall(IKeySeatV2.clearKey, ()));
            else w.execute(seat, 0, abi.encodeCall(IKeySeatV2.setKey, (px, py)));
        } else if (kind == SET_SUBMITTER) {
            IKipurseOpsAccountV56(ops).setSubmitter(abi.decode(args, (address)));
        } else revert BadKind();
        if (fee != 0) w.execute(address(USDC), 0, abi.encodeCall(IERC20Min.transfer, (ops, fee)));
        /* grok #69 ①: "withdraw everything" also empties the ops account into home, so nothing is left behind (Circle's later
           postOp refund of unused gas stays in the ops account and is shown to the user) */
        if (kind == WITHDRAW && abi.decode(args, (uint256)) == type(uint256).max) IKipurseOpsAccountV56(ops).payOut(to);
        emit Executed(wallet, kind, nonce, signer, fee);
    }

    function _structHash(address wallet, uint8 kind, bytes calldata args, uint256 fee, uint256 nonce, uint256 deadline) internal view returns (bytes32) {
        if (kind == WITHDRAW) return keccak256(abi.encode(WITHDRAW_TYPEHASH, wallet, home[wallet], abi.decode(args, (uint256)), fee, nonce, deadline));
        if (kind == SET_PAUSED) return keccak256(abi.encode(SET_PAUSED_TYPEHASH, wallet, abi.decode(args, (bool)), fee, nonce, deadline));
        if (kind == REGISTER_PERMISSION) {
            (ISpendPermissionManager.SpendPermission memory p, ISpendPermissionManager.SpendPermission memory old, bool revokeOld) =
                abi.decode(args, (ISpendPermissionManager.SpendPermission, ISpendPermissionManager.SpendPermission, bool));
            bytes32 ph = ISPMWrite(SPM).getHash(p);
            bytes32 oh = revokeOld ? ISPMWrite(SPM).getHash(old) : bytes32(0);
            return keccak256(abi.encode(REGISTER_TYPEHASH, wallet, ph, oh, fee, nonce, deadline));
        }
        if (kind == SET_PHONE_KEY) { (address seat, uint256 px, uint256 py) = abi.decode(args, (address, uint256, uint256)); return keccak256(abi.encode(SET_PHONE_TYPEHASH, wallet, seat, px, py, fee, nonce, deadline)); }
        if (kind == SET_SUBMITTER) return keccak256(abi.encode(SET_SUBMITTER_TYPEHASH, wallet, abi.decode(args, (address)), fee, nonce, deadline));
        revert BadKind();
    }
}
