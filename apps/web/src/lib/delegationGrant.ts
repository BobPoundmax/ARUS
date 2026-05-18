import { apiFetch, readApiErrorBody } from "./api";
import { sendWcTransactionBatch, type WcTxCall } from "./walletconnect";

export type DelegationPrepareResponse = {
  delegateAddress: string;
  caps: {
    maxSpend0: string;
    maxSpend1: string;
    positionValueNum: string;
    positionValueDen: string;
    symbol0: string | null;
    symbol1: string | null;
  };
  grants: WcTxCall[];
};

export async function grantDelegationForPosition(positionId: string): Promise<void> {
  const prep = await apiFetch(`/positions/${positionId}/delegation/prepare`);
  if (!prep.ok) {
    throw new Error(await readApiErrorBody(prep));
  }
  const data = (await prep.json()) as DelegationPrepareResponse;
  if (!data.grants?.length) {
    throw new Error("delegation_no_grants");
  }
  await sendWcTransactionBatch(data.grants);
  const confirm = await apiFetch(`/positions/${positionId}/delegation/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!confirm.ok) {
    throw new Error(await readApiErrorBody(confirm));
  }
}

export async function revokeDelegationForPosition(positionId: string): Promise<void> {
  const res = await apiFetch(`/positions/${positionId}/delegation`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    throw new Error(await readApiErrorBody(res));
  }
}
