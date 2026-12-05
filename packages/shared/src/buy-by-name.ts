// Pay an agent by ENS name alone: the name gives the account (checked on chain + mirror + ENSIP-28 consent), the
// routes (agent-context) and the price (com.h402.price-usd). The live 402 quote must agree with all three.
import type { AgentView } from "./ens.ts";
import { NETWORK, USDC } from "./pins.ts";
import type { Accept } from "./x402buy.ts";

export class Refused extends Error {}

/** Routes from the JSON block in agent-context (owner-written, so only used to find a URL; the quote is checked). */
export function routesOf(context: string | null): { method: string; url: string }[] {
  const block = context?.match(/```json\s*([\s\S]*?)```/)?.[1];
  try {
    const routes = JSON.parse(block ?? "{}").routes;
    return Array.isArray(routes) ? routes.filter(r => typeof r?.url === "string" && /^https:\/\//.test(r.url)).map(r => ({ method: String(r.method ?? "POST").toUpperCase(), url: r.url })) : [];
  } catch { return []; }
}

/** Pick the route for `path` (or the only route). */
export function pickRoute(agent: AgentView, path?: string) {
  const routes = routesOf(agent.records.context);
  const hit = path ? routes.find(r => new URL(r.url).pathname === path) : routes.length === 1 ? routes[0] : undefined;
  if (!hit) throw new Refused(path ? `${agent.name} does not list ${path}; it lists ${routes.map(r => new URL(r.url).pathname).join(", ") || "no routes"}` : `${agent.name} lists ${routes.length} routes; name one with path: ${routes.map(r => new URL(r.url).pathname).join(", ")}`);
  return hit;
}

/** Why a name may not be paid yet, or null. Shared by the CLI and the MCP so both refuse with the same words. */
export function nameRefusal(agent: AgentView): { code: "ens_unverified" | "ens_inactive" | "ens_unavailable"; message: string } | null {
  // A failed read is not a failed check: say the chain or mirror was unreachable, so the caller retries instead of distrusting the name.
  const down = agent.warnings.find(w => /^(address|mirror)/.test(w) && w !== "no Hedera account has this EVM alias");
  if (down && (!agent.checks.forward || !agent.checks.mirror)) return { code: "ens_unavailable", message: `could not check ${agent.name} right now (${down}); retry shortly` };
  if (!agent.checks.forward) return { code: "ens_unverified", message: `${agent.name} does not resolve to an address` };
  if (!agent.checks.mirror) return { code: "ens_unverified", message: `no Hedera account carries ${agent.name}'s address ${agent.alias}` };
  const consentDown = agent.warnings.find(w => /^(accounts|consent)/.test(w)); // the consent record could not be read: retry, not distrust
  if (!agent.checks.consent && consentDown) return { code: "ens_unavailable", message: `could not check ${agent.name}'s consent right now (${consentDown}); retry shortly` };
  if (!agent.checks.consent) return { code: "ens_unverified", message: `${agent.accountId} has no valid ENSIP-28 consent on ${agent.name}` };
  if (agent.records.status !== "active") return { code: "ens_inactive", message: `${agent.name} is ${agent.records.status ?? "not marked active"}` };
  return null;
}

/** Everything that must hold before signing. Throws Refused with the reason. Returns the price cap in atomic USDC. */
export function checkBuyable(agent: AgentView, accept?: Accept, maxUsd?: number): bigint {
  const refusal = nameRefusal(agent);
  if (refusal) throw new Refused(refusal.message);
  const advertised = agent.records.priceUsd != null && /^\d+(\.\d{1,6})?$/.test(agent.records.priceUsd) ? Number(agent.records.priceUsd) : undefined;
  // The buyer's own --max-usd always wins: an owner-written price can only lower the cap, never raise it.
  if (advertised !== undefined && maxUsd !== undefined && advertised > maxUsd) {
    throw new Refused(`${agent.name} advertises ${advertised} USD per call, above your --max-usd ${maxUsd}`);
  }
  const capUsd = advertised ?? maxUsd;
  if (capUsd === undefined) throw new Refused(`${agent.name} advertises no price (com.h402.price-usd); pass --max-usd`);
  const cap = BigInt(Math.round(capUsd * 1e6));
  if (!accept) return cap;
  if (accept.payTo !== agent.accountId) throw new Refused(`quote pays ${accept.payTo}, but ${agent.name} resolves to ${agent.accountId}`);
  if (accept.asset !== USDC || accept.network !== NETWORK) throw new Refused(`quote is ${accept.asset} on ${accept.network}, not USDC ${USDC} on ${NETWORK}`);
  if (BigInt(accept.amount) > cap) throw new Refused(`quote asks ${Number(accept.amount) / 1e6} USD, above the ${capUsd} USD the name advertises`);
  return cap;
}
