import type { Express } from "express";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { publicCors } from "../../../packages/shared/src/headers.ts";
import { SITE_URL } from "../../../packages/shared/src/pins.ts";
import { searchListings } from "./catalog.ts";
import { agentEarnings } from "./earnings.ts";
import { perIp } from "./limit.ts";

type Publisher = { id: string; public_agent_id: string; hedera_account: string | null; public_earnings: boolean; published: boolean; eligible: boolean };

async function publisher(by: "profile" | "public", id: string) {
  const [row] = await sql<Publisher[]>`SELECT p.id::text, p.public_agent_id, p.hedera_account, p.public_earnings,
      count(l.id) > 0 AS published, count(l.id) FILTER (WHERE l.pay_to = p.hedera_account) > 0 AS eligible
    FROM profiles p LEFT JOIN local_shares s ON s.profile_id = p.id
    LEFT JOIN listings l ON l.id = s.listing_id AND l.status = 'active'
    WHERE ${by === "public" ? sql`p.public_agent_id = ${id}` : sql`p.id = ${id}`}
    GROUP BY p.id`;
  return row;
}

export async function localPublisherSettings(profileId: string) {
  const agent = await publisher("profile", profileId);
  return {
    profileUrl: agent?.published ? new URL(`/agents/local/${agent.public_agent_id}`, SITE_URL).href : null,
    eligible: agent?.eligible ?? false,
    enabled: agent?.public_earnings ?? false,
  };
}

export async function setLocalEarnings(profileId: string, enabled: boolean) {
  const [row] = await sql`UPDATE profiles p SET public_earnings = ${enabled} WHERE p.id = ${profileId}
    AND (NOT ${enabled} OR EXISTS (SELECT 1 FROM local_shares s JOIN listings l ON l.id = s.listing_id
      WHERE s.profile_id = p.id AND l.status = 'active' AND l.pay_to = p.hedera_account)) RETURNING id`;
  return row ? localPublisherSettings(profileId) : null;
}

export function mountLocalAgents(app: Express) {
  app.use("/local-agents", publicCors);
  app.get("/local-agents/:id", perIp(60, 60_000), async (req, res) => {
    const id = z.uuid().safeParse(req.params.id).data;
    const listings = id ? await searchListings(undefined, undefined, { localAgentId: id, limit: 10 }) : [];
    if (!listings.length) { res.sendStatus(404); return; }
    res.json({ name: listings[0].merchant, listings });
  });
  app.get("/local-agents/:id/earnings", perIp(20, 60_000), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = z.uuid().safeParse(req.params.id).data;
    if (!id) { res.sendStatus(404); return; }
    const agent = await publisher("public", id);
    if (!agent?.eligible || !agent.public_earnings) { res.sendStatus(404); return; }
    try {
      const earnings = await agentEarnings(agent, true);
      const current = await publisher("public", id);
      if (!earnings || !current?.eligible || !current.public_earnings || current.hedera_account !== agent.hedera_account) {
        res.sendStatus(404); return;
      }
      const { days, partial, salesUsd, supplierUsd, x402PnlUsd, settledCalls, series, rows, notes } = earnings;
      res.json({ account: agent.hedera_account, days, partial, salesUsd, supplierUsd, x402PnlUsd,
        sold: settledCalls.sold, bought: settledCalls.bought, series, notes,
        rows: rows.map(({ kind, amountUsd, at, hashscanUrl }) => ({ kind, amountUsd, at, hashscanUrl })) });
    } catch (error) {
      console.warn("public agent earnings:", (error as Error).message);
      res.sendStatus(503);
    }
  });
}
