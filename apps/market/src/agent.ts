import type express from "express";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { renderDashboard } from "./agent-page.ts";
import { toAtomic, toUsd } from "./catalog.ts";
import { agentEarnings } from "./earnings.ts";
import { fundingSchema, fundingStatus, prepareFunding, requestFunding } from "./funding.ts";
import { identityTopic, publishIdentity } from "./identity.ts";
import { localPublisherSettings, setLocalEarnings } from "./local-agents.ts";
import { perIp } from "./limit.ts";
import { browserHeaders, endOwnerSession, ownerProfile, sameOrigin, startWalletLogin, walletProjectId } from "./oauth.ts";
import { PolicyError } from "./policy.ts";
import { agentReceipts, walletStatus, type Profile } from "./signer.ts";

const budgetInput = z.object({
  limitUsd: z.number().min(0).max(1000).refine(n => toUsd(toAtomic(n)) === n, "Use at most six decimal places."),
});
const listingInput = z.object({
  id: z.string().regex(/^[1-9]\d{0,18}$/).refine(id => BigInt(id) <= 9223372036854775807n),
  blocked: z.boolean(),
});

function fundingRoute(handler: (req: express.Request, profile: Profile) => Promise<unknown>): express.RequestHandler {
  return async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in to manage wallet funding." }); return; }
    try {
      const result = await handler(req, profile);
      if (!result) { res.status(404).json({ error: "This funding request is unavailable for your account." }); return; }
      res.json(result);
    } catch (error) {
      if (!(error instanceof PolicyError)) throw error;
      res.status(error.code === "bad_input" ? 400 : 409).json({ error: error.message, code: error.code });
    }
  };
}

const fundingId = (req: express.Request) => z.uuid().safeParse(req.params.id).data;

export function mountAgentPages(app: express.Express) {
  const projectId = walletProjectId;
  if (!projectId) return;
  app.use("/agent", browserHeaders);
  const asset = (file: string) => fileURLToPath(new URL(file, import.meta.url));
  app.get("/agent/assets/agent.js", (_req, res) => res.sendFile(asset("../dist/agent.js")));
  app.get("/agent/assets/agent.css", (_req, res) => res.sendFile(asset("../public/agent.css")));
  app.get("/agent", async (req, res) => {
    if (await ownerProfile(req)) { res.type("html").send(renderDashboard(projectId)); return; }
    await startWalletLogin(res);
  });
  app.get("/agent/settings", async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to open agent settings." }); return; }
    const [wallet, blocked, connections, receipts, localPublisher] = await Promise.all([
      walletStatus(profile, false),
      sql`SELECT l.id::text, l.display_name AS name, l.url, l.method
        FROM blocked_listings b JOIN listings l ON l.id = b.listing_id
        WHERE b.profile_id = ${profile.id} ORDER BY l.id`,
      sql`SELECT g.id, c.metadata->>'client_name' AS name, g.created_at AS "connectedAt",
        c.metadata->'redirect_uris'->>0 AS callback
        FROM mcp_oauth_grants g JOIN mcp_oauth_clients c ON c.id = g.client_id
        WHERE g.profile_id = ${profile.id} AND g.revoked_at IS NULL AND g.grant_expires_at > now()
        ORDER BY g.created_at DESC`,
      agentReceipts(profile, 10),
      localPublisherSettings(profile.id),
    ]);
    res.json({ wallet, blocked, connections, receipts, localPublisher });
  });
  app.post("/agent/wallet", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to create your wallet." }); return; }
    res.json(await walletStatus(profile));
  });
  app.get("/agent/earnings", perIp(15, 60_000), async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in to view agent earnings." }); return; }
    try { res.json({ earnings: await agentEarnings(profile) }); }
    catch (error) {
      console.warn("agent earnings:", (error as Error).message);
      res.status(503).json({ error: "Earnings are temporarily unavailable. Try refreshing." });
    }
  });
  app.post("/agent/earnings/publication", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in to manage public earnings." }); return; }
    const input = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Choose whether to show earnings on your profile." }); return; }
    const result = await setLocalEarnings(profile.id, input.data.enabled);
    if (!result) { res.status(409).json({ error: "Publish a local endpoint that pays your agent’s spending wallet first." }); return; }
    res.json(result);
  });
  app.post("/agent/identity", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in as the wallet owner to publish the agent identity." }); return; }
    if (!profile.hedera_account || profile.wallet_state !== "ready") {
      res.status(409).json({ error: "Create your spending wallet before publishing its identity." }); return;
    }
    const topic = identityTopic();
    if (!topic) { res.status(503).json({ error: "HCS publication is unavailable on this server." }); return; }
    res.json(await publishIdentity(profile.hedera_account, topic));
  });
  app.post("/agent/funding", sameOrigin, fundingRoute(async (req, profile) => {
    const input = fundingSchema.safeParse(req.body);
    if (!input.success) throw new PolicyError("bad_input", "Enter a decimal amount and USDC, HBAR, or a Hedera token ID.");
    return requestFunding(profile, input.data.amount, input.data.token);
  }));
  app.get("/agent/funding/:id", fundingRoute((req, profile) => {
    const id = fundingId(req);
    return id ? fundingStatus(profile, id) : Promise.resolve(undefined);
  }));
  app.post("/agent/funding/:id/prepare", sameOrigin, fundingRoute((req, profile) => {
    const id = fundingId(req);
    return id ? prepareFunding(profile, id) : Promise.resolve(undefined);
  }));
  app.post("/agent/budget", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to set the budget." }); return; }
    const input = budgetInput.safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Enter a budget from 0 to 1000 USDC with up to six decimals." }); return; }
    const limit = toAtomic(input.data.limitUsd).toString();
    const [row] = await sql`UPDATE budgets SET limit_atomic = ${limit}
      WHERE profile_id = ${profile.id} AND spent + reserved <= ${limit}
      RETURNING limit_atomic`;
    if (!row) { res.status(409).json({ error: "The cap cannot be below the amount already spent or reserved." }); return; }
    res.json({ limitUsd: toUsd(row.limit_atomic) });
  });
  // One click for a first try: raise the cap to $0.10 if it is lower. Endpoints are allowed unless blocked.
  app.post("/agent/quickstart", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to use quick start." }); return; }
    await sql`UPDATE budgets SET limit_atomic = GREATEST(limit_atomic, ${toAtomic(0.10).toString()}) WHERE profile_id = ${profile.id}`;
    res.json({ ok: true });
  });
  app.post("/agent/block", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to manage blocked endpoints." }); return; }
    const input = listingInput.safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Choose a marketplace endpoint." }); return; }
    const { id, blocked } = input.data;
    const saved = await sql.begin(async tx => {
      // The signer takes the same lock before reserving or sending a payment.
      await tx`SELECT 1 FROM budgets WHERE profile_id = ${profile.id} FOR UPDATE`;
      if (!blocked) {
        await tx`DELETE FROM blocked_listings WHERE profile_id = ${profile.id} AND listing_id = ${id}`;
        return true;
      }
      const [row] = await tx`SELECT id FROM listings WHERE id = ${id}`;
      if (!row) return false;
      await tx`INSERT INTO blocked_listings (profile_id, listing_id) VALUES (${profile.id}, ${id}) ON CONFLICT DO NOTHING`;
      return true;
    });
    if (!saved) { res.status(404).json({ error: "This listing no longer exists." }); return; }
    res.json({ blocked });
  });
  app.post("/agent/revoke", sameOrigin, async (req, res) => {
    const profile = await ownerProfile(req);
    if (!profile) { res.status(401).json({ error: "Sign in again to revoke access." }); return; }
    const grant = z.uuid().safeParse(req.body?.id);
    if (!grant.success) { res.status(400).json({ error: "Choose a connection." }); return; }
    await sql`UPDATE mcp_oauth_grants SET revoked_at = now()
      WHERE id = ${grant.data} AND profile_id = ${profile.id} AND revoked_at IS NULL`;
    res.json({ ok: true });
  });
  app.post("/agent/logout", sameOrigin, endOwnerSession);
}
