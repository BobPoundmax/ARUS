import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(3000),
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PK_ENCRYPTION_KEY: z.string().min(16),
  INTERNAL_WORKER_SECRET: z.string().min(16),
  RPC_URL_1: z.string().optional(),
  RPC_URL_8453: z.string().optional(),
  RPC_URL_10: z.string().optional(),
  RPC_URL_42161: z.string().optional(),
  RPC_URL_137: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  cached = schema.parse(process.env);
  return cached;
}
