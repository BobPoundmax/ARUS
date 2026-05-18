// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {ArusRebalanceDelegate} from "../src/ArusRebalanceDelegate.sol";

contract DeployArusRebalanceDelegate is Script {
    function run() external returns (ArusRebalanceDelegate deployed) {
        address npm = vm.envAddress("NPM_ADDRESS");
        address router = vm.envAddress("SWAP_ROUTER_ADDRESS");
        address relayer = vm.envAddress("RELAYER_ADDRESS");
        vm.startBroadcast();
        deployed = new ArusRebalanceDelegate(npm, router, relayer);
        vm.stopBroadcast();
    }
}
