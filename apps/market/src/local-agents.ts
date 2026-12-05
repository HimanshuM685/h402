import type { Express } from "express";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { publicCors } from "../../../packages/shared/src/headers.ts";
import { SITE_URL } from "../../../packages/shared/src/pins.ts";
import { searchListings } from "./catalog.ts";
import { perIp } from "./limit.ts";
import { PUBLIC_EARNINGS_DAYS, publicWalletEarnings } from "./public-earnings.ts";

const localListings = (id: string) => searchListings(undefined, undefined, { localAgentId: id, limit: 10 });

export async function localPublisherSettings(profileId: string) {
  const [agent] = await sql<{ public_agent_id: string }[]>`SELECT p.public_agent_id FROM profiles p
    WHERE p.id = ${profileId} AND EXISTS (SELECT 1 FROM local_shares s JOIN listings l ON l.id = s.listing_id
      WHERE s.profile_id = p.id AND l.status = 'active')`;
  return { profileUrl: agent ? new URL(`/agents/local/${agent.public_agent_id}`, SITE_URL).href : null };
}

export function mountLocalAgents(app: Express) {
  app.use("/local-agents", publicCors);
  app.get("/local-agents/:id", perIp(60, 60_000), async (req, res) => {
    const id = z.uuid().safeParse(req.params.id).data;
    const listings = id ? await localListings(id) : [];
    if (!listings.length) { res.sendStatus(404); return; }
    res.json({ name: listings[0].merchant, listings });
  });
  app.get("/local-agents/:id/earnings", perIp(20, 60_000), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = z.uuid().safeParse(req.params.id).data;
    const listings = id ? await localListings(id) : [];
    if (!listings.length) { res.sendStatus(404); return; }
    const accounts = [...new Set(listings.map(listing => listing.payTo))];
    const results = await Promise.allSettled(accounts.map(publicWalletEarnings));
    const wallets = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const unavailableAccounts = accounts.filter((_, index) => results[index].status === "rejected");
    if (!wallets.length) {
      console.warn("Public agent earnings are unavailable from the facilitator.");
      res.sendStatus(503);
      return;
    }
    res.json({ days: PUBLIC_EARNINGS_DAYS, wallets, unavailableAccounts });
  });
}
