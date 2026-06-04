import postgres from "postgres";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { createPublicClient, http, parseAbi } from "viem";
import { base } from "viem/chains";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "../../.env") });

const sql = postgres(process.env.DATABASE_URL!, { ssl: "require", max: 1 });
const pid = "f53984eb-ddde-403b-9e21-294d9e565709";

const [pos] = await sql`
  SELECT p.*, u.id as uid FROM positions p
  JOIN users u ON u.id = p.user_id WHERE p.id = ${pid}
`;
const [w] = await sql`
  SELECT executor_address, mode FROM wallets
  WHERE user_id = ${pos.user_id} AND revoked_at IS NULL LIMIT 1
`;
const [job] = await sql`
  SELECT * FROM jobs WHERE position_id = ${pid} AND type = 'rebalance' AND status = 'completed'
  ORDER BY updated_at DESC LIMIT 1
`;
console.log("COMPLETED JOB:", JSON.stringify({
  id: job?.id,
  updatedAt: job?.updated_at,
  payload: job?.payload,
}, null, 2));

const NPM = "0x03a520b32c04bf3b7f7be13dd393bbadbf522bd29";
const client = createPublicClient({ chain: base, transport: http(process.env.RPC_URL_8453?.split(",")[0]) });
const owner = w?.executor_address as `0x${string}`;
const balance = await client.readContract({
  address: NPM as `0x${string}`,
  abi: parseAbi(["function balanceOf(address) view returns (uint256)"]),
  functionName: "balanceOf",
  args: [owner],
});
console.log("NPM balance:", balance.toString(), "owner:", owner);

const tokenIds: string[] = [];
for (let i = 0n; i < balance && i < 20n; i++) {
  const tid = await client.readContract({
    address: NPM as `0x${string}`,
    abi: parseAbi(["function tokenOfOwnerByIndex(address,uint256) view returns (uint256)"]),
    functionName: "tokenOfOwnerByIndex",
    args: [owner, i],
  });
  tokenIds.push(tid.toString());
}
console.log("OWNED NFTs:", tokenIds);

for (const tid of tokenIds) {
  if (tid === pos.nft_token_id) continue;
  const [existing] = await sql`SELECT id, nft_token_id FROM positions WHERE nft_token_id = ${tid} AND user_id = ${pos.user_id}`;
  console.log(`NFT ${tid}: in DB =`, existing ? existing.id : "NOT LINKED");
}

await sql.end();
