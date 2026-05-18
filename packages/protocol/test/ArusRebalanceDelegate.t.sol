// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ArusRebalanceDelegate} from "../src/ArusRebalanceDelegate.sol";

contract MockERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "bal");
        require(allowance[from][msg.sender] >= amount, "allow");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockNPM {
    mapping(uint256 => address) public owners;
    mapping(address => mapping(address => bool)) public approvedForAll;

    function setOwner(uint256 tokenId, address owner) external {
        owners[tokenId] = owner;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return owners[tokenId];
    }

    function setApprovedForAll(address operator, bool approved) external {
        approvedForAll[msg.sender][operator] = approved;
    }

    function isApprovedForAll(address owner, address operator) external view returns (bool) {
        return approvedForAll[owner][operator];
    }
}

contract ArusRebalanceDelegateTest is Test {
    ArusRebalanceDelegate delegate;
    MockERC20 token0;
    MockERC20 token1;
    MockNPM npm;

    address user = address(0xBEEF);
    address relayer = address(0xCAFE);

    function setUp() public {
        token0 = new MockERC20();
        token1 = new MockERC20();
        npm = new MockNPM();
        delegate = new ArusRebalanceDelegate(address(npm), address(0xDEAD), relayer);
        npm.setOwner(1, user);
        token0.mint(user, 10_000e6);
        token1.mint(user, 10 ether);
    }

    function _grant() internal {
        vm.startPrank(user);
        npm.setApprovedForAll(address(delegate), true);
        token0.approve(address(delegate), type(uint256).max);
        token1.approve(address(delegate), type(uint256).max);
        vm.stopPrank();
    }

    function testRegisterAndRevoke() public {
        _grant();
        vm.prank(relayer);
        uint256 id = delegate.registerDelegation(user, 1, address(token0), address(token1), 3000, 4e9, 4e18);
        assertEq(id, 1);

        vm.prank(user);
        delegate.revokeDelegation(id);
    }

    function testRebalanceCapExceeded() public {
        _grant();
        vm.prank(relayer);
        uint256 id = delegate.registerDelegation(user, 1, address(token0), address(token1), 3000, 100, 100);

        ArusRebalanceDelegate.Call[] memory calls = new ArusRebalanceDelegate.Call[](1);
        calls[0] = ArusRebalanceDelegate.Call({
            to: address(token0),
            value: 0,
            data: abi.encodeWithSignature("transferFrom(address,address,uint256)", user, address(0xdead), 200)
        });

        vm.prank(relayer);
        vm.expectRevert(ArusRebalanceDelegate.CapExceeded.selector);
        delegate.rebalance(id, calls);
    }
}
