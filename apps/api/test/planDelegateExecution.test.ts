import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData } from "viem";
import { erc20Abi } from "../src/services/uniswap/abis.js";
import { planDelegateExecution } from "../src/services/delegation/planDelegateExecution.js";

test("planDelegateExecution strips approve and schedules fundFromUser", () => {
  const approve = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: ["0x0000000000000000000000000000000000000001", 100n],
  });
  const plan = planDelegateExecution([
    {
      chainId: 8453,
      to: "0x00000000000000000000000000000000000000aa",
      data: approve,
      value: 0n,
    },
    {
      chainId: 8453,
      to: "0x00000000000000000000000000000000000000bb",
      data: "0x",
      value: 0n,
    },
  ]);
  assert.equal(plan.calls.length, 1);
  assert.equal(plan.fundFromUser.length, 1);
  assert.equal(plan.fundFromUser[0]!.amount, 100n);
});
