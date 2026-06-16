import { createPublicClient, http, parseAbi } from "viem";
import { base } from "viem/chains";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const __dirname = dirname(fileURLToPath(import.meta.url));
const envText = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
const dbUrl = envText.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim();
const sql = postgres(dbUrl, { ssl: "require", max: 1 });

const EXECUTOR = "0x24a089c54A49e7d7CEd14Ba85530762478f7a6A2";
const NPM = "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1";
const abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
  "function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)",
]);

const client = createPublicClient({
  chain: base,
  transport: http("https://mainnet.base.org", { timeout: 30_000 }),
});

const bal = await client.readContract({ address: NPM, abi, functionName: "balanceOf", args: [EXECUTOR] });
const owned = [];
for (let i = 0n; i < bal; i++) {
  const id = await client.readContract({
    address: NPM,
    abi,
    functionName: "tokenOfOwnerByIndex",
    args: [EXECUTOR, i],
  });
  const pos = await client.readContract({ address: NPM, abi, functionName: "positions", args: [id] });
  owned.push({ tokenId: id.toString(), liquidity: pos[7].toString() });
}

const dbRows = await sql`
  SELECT nft_token_id, status, id, created_at
  FROM positions
  WHERE chain_id = 8453
    AND user_id = (SELECT user_id FROM wallets WHERE lower(executor_address) = lower(${EXECUTOR}) AND revoked_at IS NULL LIMIT 1)`;

const dbByNft = new Map(dbRows.map((r) => [r.nft_token_id, r]));

console.log("=== ON-CHAIN NFTs (Base) ===");
console.log(JSON.stringify(owned, null, 2));

console.log("\n=== ORPHAN / MISMATCH ===");
for (const o of owned) {
  const row = dbByNft.get(o.tokenId);
  if (!row) {
    console.log(`ONCHAIN_ONLY tokenId=${o.tokenId} liquidity=${o.liquidity}`);
  } else if (row.status !== "active" && BigInt(o.liquidity) > 0n) {
    console.log(`CLOSED_BUT_FUNDED tokenId=${o.tokenId} dbStatus=${row.status} liquidity=${o.liquidity} positionId=${row.id}`);
  }
}

await sql.end();
