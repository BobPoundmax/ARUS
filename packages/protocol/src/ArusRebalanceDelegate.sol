// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface INonfungiblePositionManager {
    function ownerOf(uint256 tokenId) external view returns (address);
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

/// @title ARUS rebalance delegate — scoped NPM operator + ERC20 spend caps for auto-rebalance.
/// @notice Relayer submits rebalance batches; contract enforces caps and allowed call targets.
contract ArusRebalanceDelegate {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    struct Delegation {
        address user;
        address token0;
        address token1;
        uint24 fee;
        uint256 nftTokenId;
        uint256 maxSpend0;
        uint256 maxSpend1;
        uint256 spent0;
        uint256 spent1;
        bool active;
    }

    address public immutable npm;
    address public immutable swapRouter;

    address public owner;
    address public relayer;

    uint256 public nextDelegationId = 1;
    mapping(uint256 => Delegation) public delegations;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event RelayerUpdated(address indexed relayer);
    event DelegationRegistered(
        uint256 indexed delegationId,
        address indexed user,
        uint256 nftTokenId,
        address token0,
        address token1,
        uint24 fee,
        uint256 maxSpend0,
        uint256 maxSpend1
    );
    event DelegationRevoked(uint256 indexed delegationId);
    event TokenIdRotated(uint256 indexed delegationId, uint256 newTokenId);
    event RebalanceExecuted(uint256 indexed delegationId, uint256 spent0Delta, uint256 spent1Delta);
    event FundedFromUser(uint256 indexed delegationId, address indexed token, uint256 amount);

    error NotOwner();
    error NotRelayer();
    error DelegationInactive();
    error InvalidDelegation();
    error TargetNotAllowed();
    error CapExceeded();
    error CallFailed();
    error InsufficientGrants();
    error NotPositionOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyRelayer() {
        if (msg.sender != relayer) revert NotRelayer();
        _;
    }

    constructor(address npm_, address swapRouter_, address relayer_) {
        require(npm_ != address(0) && swapRouter_ != address(0), "zero_address");
        npm = npm_;
        swapRouter = swapRouter_;
        owner = msg.sender;
        relayer = relayer_;
    }

    function setRelayer(address relayer_) external onlyOwner {
        relayer = relayer_;
        emit RelayerUpdated(relayer_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "zero_owner");
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

  /// @notice Register delegation after user granted ERC20 allowances and NPM operator to this contract.
    function registerDelegation(
        address user,
        uint256 nftTokenId,
        address token0,
        address token1,
        uint24 fee,
        uint256 maxSpend0,
        uint256 maxSpend1
    ) external returns (uint256 delegationId) {
        if (msg.sender != relayer && msg.sender != user) revert NotRelayer();
        if (user == address(0) || token0 == address(0) || token1 == address(0)) revert InvalidDelegation();
        if (INonfungiblePositionManager(npm).ownerOf(nftTokenId) != user) revert NotPositionOwner();
        _requireGrants(user, token0, token1, maxSpend0, maxSpend1);

        delegationId = nextDelegationId++;
        Delegation storage d = delegations[delegationId];
        d.user = user;
        d.token0 = token0;
        d.token1 = token1;
        d.fee = fee;
        d.nftTokenId = nftTokenId;
        d.maxSpend0 = maxSpend0;
        d.maxSpend1 = maxSpend1;
        d.active = true;

        emit DelegationRegistered(
            delegationId, user, nftTokenId, token0, token1, fee, maxSpend0, maxSpend1
        );
    }

    function revokeDelegation(uint256 delegationId) external {
        Delegation storage d = delegations[delegationId];
        if (d.user == address(0)) revert InvalidDelegation();
        if (msg.sender != d.user && msg.sender != relayer && msg.sender != owner) revert NotRelayer();
        d.active = false;
        emit DelegationRevoked(delegationId);
    }

    function rotateTokenId(uint256 delegationId, uint256 newTokenId) external onlyRelayer {
        Delegation storage d = delegations[delegationId];
        if (!d.active) revert DelegationInactive();
        if (INonfungiblePositionManager(npm).ownerOf(newTokenId) != d.user) revert NotPositionOwner();
        d.nftTokenId = newTokenId;
        emit TokenIdRotated(delegationId, newTokenId);
    }

    /// @notice Pull tokens from user into contract (counts toward spend caps).
    function fundFromUser(uint256 delegationId, address token, uint256 amount) external onlyRelayer {
        Delegation storage d = delegations[delegationId];
        if (!d.active) revert DelegationInactive();
        if (amount == 0) return;
        if (token != d.token0 && token != d.token1) revert TargetNotAllowed();
        if (!_transferFromUser(d, token, amount)) revert CallFailed();
        emit FundedFromUser(delegationId, token, amount);
    }

    /// @notice Execute whitelisted calls as this contract (NPM operator + router swaps).
    function rebalance(uint256 delegationId, Call[] calldata calls) external onlyRelayer {
        Delegation storage d = delegations[delegationId];
        if (!d.active) revert DelegationInactive();
        if (INonfungiblePositionManager(npm).ownerOf(d.nftTokenId) != d.user) revert NotPositionOwner();

        uint256 b0 = IERC20(d.token0).balanceOf(d.user);
        uint256 b1 = IERC20(d.token1).balanceOf(d.user);

        for (uint256 i = 0; i < calls.length; i++) {
            if (!_isAllowedTarget(d, calls[i].to)) revert TargetNotAllowed();
            (bool ok, ) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed();
        }

        uint256 a0 = IERC20(d.token0).balanceOf(d.user);
        uint256 a1 = IERC20(d.token1).balanceOf(d.user);
        uint256 delta0 = b0 > a0 ? b0 - a0 : 0;
        uint256 delta1 = b1 > a1 ? b1 - a1 : 0;

        if (d.spent0 + delta0 > d.maxSpend0 || d.spent1 + delta1 > d.maxSpend1) revert CapExceeded();
        d.spent0 += delta0;
        d.spent1 += delta1;
        emit RebalanceExecuted(delegationId, delta0, delta1);
    }

    function verifyGrants(
        address user,
        address token0,
        address token1,
        uint256 maxSpend0,
        uint256 maxSpend1
    ) external view returns (bool) {
        return _hasGrants(user, token0, token1, maxSpend0, maxSpend1);
    }

    function _requireGrants(
        address user,
        address token0,
        address token1,
        uint256 maxSpend0,
        uint256 maxSpend1
    ) internal view {
        if (!_hasGrants(user, token0, token1, maxSpend0, maxSpend1)) revert InsufficientGrants();
    }

    function _hasGrants(
        address user,
        address token0,
        address token1,
        uint256 maxSpend0,
        uint256 maxSpend1
    ) internal view returns (bool) {
        if (!INonfungiblePositionManager(npm).isApprovedForAll(user, address(this))) return false;
        if (IERC20(token0).allowance(user, address(this)) < maxSpend0) return false;
        if (IERC20(token1).allowance(user, address(this)) < maxSpend1) return false;
        return true;
    }

    function _isAllowedTarget(Delegation storage d, address target) internal view returns (bool) {
        return target == npm || target == swapRouter || target == d.token0 || target == d.token1;
    }

    function _transferFromUser(Delegation storage d, address token, uint256 amount) internal returns (bool) {
        return IERC20(token).transferFrom(d.user, address(this), amount);
    }
}
