import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { ensureSubscriptionColumns } from "../src/db/ensureSubscriptionColumns.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });

const raw = process.env.DATABASE_URL?.trim();
if (!raw) throw new Error("DATABASE_URL is not set");

await ensureSubscriptionColumns(raw);
console.log("ensureSubscriptionColumns done");
