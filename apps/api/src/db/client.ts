import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import type { Env } from "../lib/env.js";

export type Db = ReturnType<typeof createDb>;

export function createDb(env: Env) {
  const sql = postgres(env.DATABASE_URL, { max: 10 });
  return drizzle(sql, { schema });
}
