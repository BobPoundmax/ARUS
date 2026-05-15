import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  getNetworks,
  getPairsForChain,
  getTokens,
  isSupportedChainId,
  loadRegistry,
  type Db,
} from "../services/registry.js";

export function registerRegistryRoutes(app: FastifyInstance, db: Db): void {
  app.get("/registry/networks", async (_req, reply) => {
    await loadRegistry(db);
    const networks = getNetworks().map((n) => ({
      chainId: n.chainId,
      name: n.name,
      nativeSymbol: n.nativeSymbol,
      sortOrder: n.sortOrder,
    }));
    return reply.send({ networks });
  });

  app.get("/registry/tokens", async (req, reply) => {
    const query = z.object({ chainId: z.coerce.number().int() }).safeParse(req.query);
    if (!query.success) return reply.status(400).send({ error: "invalid_query" });
    await loadRegistry(db);
    if (!isSupportedChainId(query.data.chainId)) {
      return reply.status(400).send({ error: "unsupported_chain" });
    }
    const tokens = getTokens(query.data.chainId).map((t) => ({
      symbol: t.symbol,
      address: t.address,
      decimals: t.decimals,
      sortOrder: t.sortOrder,
      tier: t.tier,
      uiLabel: t.uiLabel ?? null,
    }));
    return reply.send({ chainId: query.data.chainId, tokens });
  });

  app.get("/registry/pairs", async (req, reply) => {
    const query = z.object({ chainId: z.coerce.number().int() }).safeParse(req.query);
    if (!query.success) return reply.status(400).send({ error: "invalid_query" });
    await loadRegistry(db);
    if (!isSupportedChainId(query.data.chainId)) {
      return reply.status(400).send({ error: "unsupported_chain" });
    }
    const pairs = getPairsForChain(query.data.chainId);
    return reply.send({ chainId: query.data.chainId, pairs });
  });
}
