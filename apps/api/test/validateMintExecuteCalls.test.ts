import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import { validateMintExecuteCalls } from "../src/services/uniswap/validateMintExecuteCalls.ts";
import { erc20Abi, npmAbi, swapRouter02Abi } from "../src/services/uniswap/abis.ts";

const SWAP_ROUTER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;
const NPM = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const;
const SELF = "0x1111111111111111111111111111111111111111" as const;
const ATTACKER = "0x9999999999999999999999999999999999999999" as const;
const TOKEN0 = "0x2222222222222222222222222222222222222222" as const;
const TOKEN1 = "0x3333333333333333333333333333333333333333" as const;

const CHAIN_ID = 8453;
const getAddresses = () => ({ swapRouter02: SWAP_ROUTER, nonfungiblePositionManager: NPM });

function call(data: `0x${string}`, to: string, value = "0") {
  return { chainId: CHAIN_ID, to, data, value };
}

function approveData(spender: `0x${string}`) {
  return encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 1000n] });
}

function swapData(recipient: `0x${string}`) {
  return encodeFunctionData({
    abi: swapRouter02Abi,
    functionName: "exactInputSingle",
    args: [
      {
        tokenIn: TOKEN0,
        tokenOut: TOKEN1,
        fee: 500,
        recipient,
        amountIn: 100n,
        amountOutMinimum: 90n,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
}

function mintData(recipient: `0x${string}`) {
  return encodeFunctionData({
    abi: npmAbi,
    functionName: "mint",
    args: [
      {
        token0: TOKEN0,
        token1: TOKEN1,
        fee: 500,
        tickLower: -100,
        tickUpper: 100,
        amount0Desired: 1n,
        amount1Desired: 1n,
        amount0Min: 0n,
        amount1Min: 0n,
        recipient,
        deadline: 9999999999n,
      },
    ],
  });
}

test("accepts legitimate approve / swap / mint with self recipient", () => {
  const calls = [
    call(approveData(NPM), TOKEN0),
    call(approveData(SWAP_ROUTER), TOKEN1),
    call(swapData(SELF), SWAP_ROUTER),
    call(mintData(SELF), NPM),
  ];
  assert.deepEqual(validateMintExecuteCalls(calls, { executorAddress: SELF, getAddresses }), {
    ok: true,
  });
});

test("rejects approve to an arbitrary spender", () => {
  const res = validateMintExecuteCalls([call(approveData(ATTACKER), TOKEN0)], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "approve_spender_not_allowed" });
});

test("rejects swap whose recipient is not self", () => {
  const res = validateMintExecuteCalls([call(swapData(ATTACKER), SWAP_ROUTER)], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "swap_recipient_not_self" });
});

test("rejects mint whose recipient is not self", () => {
  const res = validateMintExecuteCalls([call(mintData(ATTACKER), NPM)], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "mint_recipient_not_self" });
});

test("rejects swap routed to an unexpected target", () => {
  const res = validateMintExecuteCalls([call(swapData(SELF), ATTACKER)], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "swap_wrong_router" });
});

test("rejects an ERC20 transfer (arbitrary fund movement)", () => {
  const transferAbi = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);
  const data = encodeFunctionData({ abi: transferAbi, functionName: "transfer", args: [ATTACKER, 1000n] });
  const res = validateMintExecuteCalls([call(data, TOKEN0)], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "call_not_allowed" });
});

test("rejects any non-zero native value", () => {
  const res = validateMintExecuteCalls([call(mintData(SELF), NPM, "1")], {
    executorAddress: SELF,
    getAddresses,
  });
  assert.deepEqual(res, { ok: false, error: "native_value_not_allowed" });
});

test("rejects empty calls", () => {
  assert.deepEqual(validateMintExecuteCalls([], { executorAddress: SELF, getAddresses }), {
    ok: false,
    error: "empty_calls",
  });
});

test("rejects calls on an unsupported chain", () => {
  const throwing = () => {
    throw new Error("registry_contracts_not_cached");
  };
  const res = validateMintExecuteCalls([call(mintData(SELF), NPM)], {
    executorAddress: SELF,
    getAddresses: throwing,
  });
  assert.deepEqual(res, { ok: false, error: "unsupported_chain" });
});
