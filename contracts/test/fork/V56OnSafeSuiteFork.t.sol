// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;
// KIP-49 (2) (decision 255, Claude): V5.6 owner relay pointed at the Safe-administered suite ("v5.5s") that is LIVE on Base since
// 2026-12-03 (decision 254). Runs on a Base mainnet fork against the real new trust / adapter / factory / SPM / USDC; skipped without FORK_URL.
//   FORK_URL=https://mainnet.base.org forge test --match-path test/fork/V56OnSafeSuiteFork.t.sol -vv
import {Test} from "forge-std/Test.sol";
import {CoinbaseSmartWallet} from "smart-wallet/CoinbaseSmartWallet.sol";
import {CoinbaseSmartWalletFactory} from "smart-wallet/CoinbaseSmartWalletFactory.sol";
import {ISpendPermissionManager} from "../../src/ISpendPermissionManager.sol";
import {KipurseOwnerRelayV1} from "../../src/KipurseOwnerRelayV1.sol";
import {KipurseOwnerOpsAccountV1, KipurseOwnerOpsFactoryV1} from "../../src/KipurseOwnerOpsAccountV1.sol";
import {KipurseKeySeatV2} from "../../src/KipurseKeySeatV2.sol";
import {KipurseAdapterV55} from "../../src/KipurseAdapterV55.sol";
import {Permission} from "../../src/KipurseErrors.sol";

interface ITrustRead { function paused(address) external view returns (bool); function core() external view returns (address); }
interface IAdapterRead { function vaultOf(address) external view returns (address); function vaultAddress(address) external view returns (address);
    function trust() external view returns (address); function fees() external view returns (address); }
interface IFeeRead { function admin() external view returns (address); function feeRecipient() external view returns (address); function feePpm() external view returns (uint256); }
interface IVaultRead { function permissionHash() external view returns (bytes32); }
interface ISPMRead { function getHash(ISpendPermissionManager.SpendPermission calldata p) external view returns (bytes32);
    function isValid(ISpendPermissionManager.SpendPermission calldata p) external view returns (bool); }
interface IERC20 { function balanceOf(address) external view returns (uint256); }

contract V56OnSafeSuiteFork is Test {
    // live Base mainnet
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant SPM = 0xf85210B21cC50302F477BA56686d2019dC9b67Ad;
    address constant CBSW_FACTORY = 0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842;
    address constant EP = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address constant PM = 0x6C973eBe80dCD8660841D4356bf15c32460271C9;
    address constant SAFE = 0x82ecF6e2F76eE100E4676dabe193bca6bcab64fD;
    // v5.5s (Safe-administered, decision 254)
    address constant TRUST_S = 0x1de518fAA5BbA3100e57f46B0B29b130462FC171;
    address constant ADAPTER_S = 0xB885E42469ff21e151199786f0bbe482F960918d;
    address constant FEE_S = 0x32E380236d4b716631473745A664Bc9dCD547763;
    // old V5.5 (must never be touched by a relay pointed at v5.5s)
    address constant TRUST_55 = 0xDBb66b5E7a2773e0419093Ea5cf6E70E68A747B4;
    address constant ADAPTER_55 = 0x53F99af228A165A312Ed4A7E47447a9137dbf03e;

    // keys derived from a label: well-known small keys (0xB0B, ...) carry EIP-7702 delegations on Base mainnet and are not plain EOAs there
    uint256 ownerKey = uint256(keccak256("kip49-v56-fork-owner")); address owner; uint256 subKey = uint256(keccak256("kip49-v56-fork-submitter")); address submitter;
    KipurseOwnerRelayV1 relay; KipurseOwnerOpsFactoryV1 opsF; KipurseOwnerOpsAccountV1 ops; CoinbaseSmartWallet wallet; KipurseKeySeatV2 seat;
    bool on;

    function setUp() public {
        string memory u = vm.envOr("FORK_URL", string(""));
        if (bytes(u).length == 0) return;
        vm.createSelectFork(u); on = true;
        owner = vm.addr(ownerKey); submitter = vm.addr(subKey);
        assertEq(owner.code.length, 0, "owner must be a plain EOA on the fork");
        // the deployed suite is what the plan said (fails loudly if the addresses are wrong)
        assertGt(ADAPTER_S.code.length, 0); assertEq(IAdapterRead(ADAPTER_S).trust(), TRUST_S); assertEq(IAdapterRead(ADAPTER_S).fees(), FEE_S);
        assertEq(ITrustRead(TRUST_S).core(), ADAPTER_S);
        assertEq(IFeeRead(FEE_S).admin(), SAFE); assertEq(IFeeRead(FEE_S).feeRecipient(), SAFE); assertEq(IFeeRead(FEE_S).feePpm(), 1000);
        // V5.6, same order as KipurseV56Deployer: impl, factory, relay (relay address predicted)
        address relayAddr = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 2);
        KipurseOwnerOpsAccountV1 impl = new KipurseOwnerOpsAccountV1(address(this), PM, address(0), USDC, bytes32(uint256(1)), relayAddr, 300_000, 6, 50_000);
        opsF = new KipurseOwnerOpsFactoryV1(address(impl), submitter);
        relay = new KipurseOwnerRelayV1(USDC, SPM, TRUST_S, ADAPTER_S, address(opsF));
        assertEq(address(relay), relayAddr);
        // a v5.5s wallet: owners [Base Account, key seat V2 bound to the NEW trust, SPM], nonce 0, on the live Coinbase factory; relay added after
        seat = new KipurseKeySeatV2(CBSW_FACTORY, owner, SPM, TRUST_S);
        bytes[] memory o = new bytes[](3); o[0] = abi.encode(owner); o[1] = abi.encode(address(seat)); o[2] = abi.encode(SPM);
        wallet = CoinbaseSmartWalletFactory(CBSW_FACTORY).createAccount(o, 0);
        assertEq(seat.wallet(), address(wallet), "seat computes the wallet from the new trust");
        vm.prank(owner); wallet.addOwnerAddress(address(relay));
        ops = KipurseOwnerOpsAccountV1(opsF.create(address(wallet)));
        vm.prank(address(wallet)); relay.bind(address(wallet), owner);
        deal(USDC, address(wallet), 20e6); deal(USDC, address(ops), 100_000);
    }

    function _run(uint8 kind, bytes memory args, uint256 fee, uint256 nonce) internal {
        uint256 dl = block.timestamp + 600;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, relay.digest(address(wallet), kind, args, fee, nonce, dl));
        ops.run(abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), kind, args, fee, nonce, dl, owner, abi.encodePacked(r, s, v))));   // this contract = the ops account's ENTRYPOINT
    }

    function _perm(uint256 salt) internal view returns (ISpendPermissionManager.SpendPermission memory p) {
        KipurseAdapterV55.Policy memory pol = KipurseAdapterV55.Policy({executor: submitter, guardian: address(0), single: 1e6, daily: 2e6, term: 5e6,
            openSingle: 0, openDaily: 0, verifiedSingle: 0, verifiedDaily: 0, registry: address(0), maxFeePpm: 1000, maxNetworkFee: 50_000});
        p = ISpendPermissionManager.SpendPermission({account: address(wallet), spender: ADAPTER_S, token: USDC, allowance: 5e6, period: 30 days,
            start: uint48(block.timestamp), end: uint48(block.timestamp + 30 days), salt: salt, extraData: abi.encode(pol)});
    }

    function test_fork_setPaused_writesTheNewTrustOnly() public {
        if (!on) { vm.skip(true); return; }
        _run(2, abi.encode(true), 0, 1);
        assertTrue(ITrustRead(TRUST_S).paused(address(wallet)), "paused on the v5.5s trust");
        assertFalse(ITrustRead(TRUST_55).paused(address(wallet)), "old V5.5 trust untouched");
        _run(2, abi.encode(false), 0, 2);
        assertFalse(ITrustRead(TRUST_S).paused(address(wallet)));
    }

    function test_fork_registerPermission_opensTheNewVault() public {
        if (!on) { vm.skip(true); return; }
        ISpendPermissionManager.SpendPermission memory p = _perm(1);
        ISpendPermissionManager.SpendPermission memory none;
        _run(3, abi.encode(p, none, false), 10_000, 3);
        address v = IAdapterRead(ADAPTER_S).vaultOf(address(wallet));
        assertTrue(v != address(0) && v.code.length > 0, "vault opened on v5.5s");
        assertEq(v, IAdapterRead(ADAPTER_S).vaultAddress(address(wallet)), "at the predicted address");
        assertEq(IVaultRead(v).permissionHash(), ISPMRead(SPM).getHash(p), "session = this permission");
        assertTrue(ISPMRead(SPM).isValid(p));
        assertEq(IAdapterRead(ADAPTER_55).vaultOf(address(wallet)), address(0), "nothing on the old V5.5 adapter");
        assertEq(IERC20(USDC).balanceOf(address(ops)), 100_000 + 10_000, "fee leg wallet -> own ops account");
    }

    function test_fork_registerPermission_withOldAdapterAsSpender_refused() public {
        if (!on) { vm.skip(true); return; }
        ISpendPermissionManager.SpendPermission memory p = _perm(2); p.spender = ADAPTER_55;
        ISpendPermissionManager.SpendPermission memory none;
        uint256 dl = block.timestamp + 600; bytes memory args = abi.encode(p, none, false);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, relay.digest(address(wallet), 3, args, 0, 4, dl));
        bytes memory c = abi.encodeCall(KipurseOwnerRelayV1.exec, (address(wallet), 3, args, 0, 4, dl, owner, abi.encodePacked(r, s, v)));
        vm.expectRevert(Permission.selector); ops.run(c);   // the v5.5s adapter refuses a permission whose spender is not itself
    }

    function test_fork_withdraw_onlyToHome() public {
        if (!on) { vm.skip(true); return; }
        uint256 h0 = IERC20(USDC).balanceOf(owner);
        _run(1, abi.encode(uint256(3e6)), 9000, 5);
        assertEq(IERC20(USDC).balanceOf(owner) - h0, 3e6, "real USDC reached home");
        assertEq(IERC20(USDC).balanceOf(address(wallet)), 20e6 - 3e6 - 9000);
    }

    function test_fork_relayImmutables() public {
        if (!on) { vm.skip(true); return; }
        assertEq(relay.TRUST(), TRUST_S); assertEq(relay.ADAPTER(), ADAPTER_S); assertEq(relay.SPM(), SPM); assertEq(address(relay.USDC()), USDC);
        assertEq(relay.opsAccountOf(address(wallet)), address(ops));
    }
}
