import { randomBytes, randomUUID } from "node:crypto";
import type express from "express";
import { InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { z } from "zod";
import { sha256 } from "../../../packages/shared/src/canon.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { NETWORK, PUBLIC_URL } from "../../../packages/shared/src/pins.ts";
import { renderWalletLogin } from "./agent-page.ts";
import { memoFor, open, seal, walletIssuer, type Profile } from "./signer.ts";
import { accountPattern, verifyHederaAccount, walletChallenge } from "./wallet-proof.ts";

const issuer = new URL(PUBLIC_URL);
const resourceUrl = new URL("/mcp", issuer);
export const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceUrl);
export const agentUrl = new URL("/agent", issuer).href;
export const walletProjectId = process.env.WALLETCONNECT_PROJECT_ID?.trim();
const scope = "h402:agent";
const accessSeconds = 3600;
const ownerSeconds = 1800;
const cookiePrefix = issuer.protocol === "https:" ? "__Host-" : "";
const cookieOptions = { httpOnly: true, secure: issuer.protocol === "https:", sameSite: "lax", path: "/" } as const;
const ownerCookie = `${cookiePrefix}h402_owner`;
const loginCookie = (id: string) => `${cookiePrefix}h402_login_${id}`;
const secret = () => randomBytes(32).toString("base64url");
const allowedScopes = (scopes?: string[]) => !scopes?.some(s => s !== scope);
const resourceMatches = (resource?: URL) => !resource || resource.href === resourceUrl.href;

function readCookie(req: express.Request, name: string) {
  return req.get("cookie")?.split(/;\s*/).find(c => c.startsWith(`${name}=`))?.slice(name.length + 1);
}

type Login = {
  id: string; expires_at: Date; client_id: string | null;
  redirect_uri: string | null; pkce: string | null; state: string | null;
};

export async function startWalletLogin(res: express.Response, client?: OAuthClientInformationFull, params?: AuthorizationParams) {
  const id = randomUUID();
  const nonce = secret();
  await sql`INSERT INTO mcp_wallet_logins (id, browser_hash, expires_at, client_id, redirect_uri, pkce, state)
    VALUES (${id}, ${sha256(nonce)}, now() + interval '15 minutes', ${client?.client_id ?? null},
      ${params?.redirectUri ?? null}, ${params?.codeChallenge ?? null}, ${params?.state ?? null})`;
  res.cookie(loginCookie(id), nonce, { ...cookieOptions, maxAge: 900_000 }) // pairing plus signing can take a while
    .type("html").send(renderWalletLogin(walletProjectId!, id, params?.redirectUri, client?.client_name));
}

async function getLogin(req: express.Request, id: string) {
  const cookie = readCookie(req, loginCookie(id));
  if (!cookie) return;
  const [login] = await sql<Login[]>`SELECT id, expires_at, client_id, redirect_uri, pkce, state
    FROM mcp_wallet_logins WHERE id = ${id} AND browser_hash = ${sha256(cookie)} AND expires_at > now()`;
  return login;
}

const loginFields = z.object({ id: z.uuid(), account: z.string().regex(accountPattern) });
const proofFields = loginFields.extend({ signatureMap: z.base64().min(4).max(4096) });

export function browserHeaders(_req: express.Request, res: express.Response, next: express.NextFunction) {
  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; "
      + "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; "
      + "connect-src 'self' https://*.walletconnect.com https://*.walletconnect.org wss://*.walletconnect.com wss://*.walletconnect.org; "
      + "frame-src https://verify.walletconnect.org https://verify.walletconnect.com; "
      + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
}

export function sameOrigin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.get("origin") !== issuer.origin || !req.is("application/json")) {
    res.status(403).json({ error: "Open the h402 page to authorize this action." });
    return;
  }
  next();
}

export async function ownerProfile(req: express.Request): Promise<Profile | undefined> {
  const cookie = readCookie(req, ownerCookie);
  if (!cookie) return;
  const [profile] = await sql<Profile[]>`SELECT p.* FROM mcp_owner_sessions s JOIN profiles p ON p.id = s.profile_id
    WHERE s.session_hash = ${sha256(cookie)} AND s.expires_at > now()`;
  return profile;
}

export async function endOwnerSession(req: express.Request, res: express.Response) {
  const cookie = readCookie(req, ownerCookie);
  if (cookie) await sql`DELETE FROM mcp_owner_sessions WHERE session_hash = ${sha256(cookie)}`;
  res.clearCookie(ownerCookie, cookieOptions).json({ ok: true });
}

function oauthLoginRoutes(app: express.Express) {
  app.post("/agent/login/challenge", browserHeaders, sameOrigin, async (req, res) => {
    const fields = loginFields.safeParse(req.body);
    if (!fields.success) { res.status(400).json({ error: "Select a Hedera testnet account." }); return; }
    const { id, account } = fields.data;
    const login = await getLogin(req, id);
    if (!login) { res.status(400).json({ error: "This connection expired. Start again." }); return; }
    res.json({ message: walletChallenge(issuer.origin, id, account, login.expires_at, login.redirect_uri ?? undefined) });
  });

  app.post("/agent/login/complete", browserHeaders, sameOrigin, async (req, res) => {
    const fields = proofFields.safeParse(req.body);
    if (!fields.success) { res.status(400).json({ error: "A Hedera testnet wallet signature is required." }); return; }
    const { id, account, signatureMap } = fields.data;
    const login = await getLogin(req, id);
    if (!login) { res.status(400).json({ error: "This connection expired. Start again." }); return; }
    const message = walletChallenge(issuer.origin, id, account, login.expires_at, login.redirect_uri ?? undefined);
    if (!(await verifyHederaAccount(account, message, signatureMap))) {
      res.status(401).json({ error: "The signature did not match a supported key on that Hedera testnet account." });
      return;
    }

    const subject = `${NETWORK}:${account}`;
    const code = secret();
    const ownerSession = secret();
    const previousOwner = readCookie(req, ownerCookie);
    const used = await sql.begin(async tx => {
      const [claimed] = await tx`DELETE FROM mcp_wallet_logins WHERE id = ${id} AND expires_at > now() RETURNING id`;
      if (!claimed) return false;

      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${subject}, 0))`;
      let [identity] = await tx`SELECT profile_id FROM wallet_identities WHERE account = ${subject}`;
      if (!identity) {
        const profileSubject = randomUUID();
        const [profile] = await tx`INSERT INTO profiles (issuer, subject, memo)
          VALUES (${walletIssuer}, ${profileSubject}, ${memoFor(walletIssuer, profileSubject)}) RETURNING id`;
        await tx`INSERT INTO budgets (profile_id, limit_atomic) VALUES (${profile.id}, 0)`;
        [identity] = await tx`INSERT INTO wallet_identities (account, profile_id)
          VALUES (${subject}, ${profile.id}) RETURNING profile_id`;
      }
      if (previousOwner) await tx`DELETE FROM mcp_owner_sessions WHERE session_hash = ${sha256(previousOwner)}`;
      await tx`INSERT INTO mcp_owner_sessions (session_hash, profile_id, expires_at)
        VALUES (${sha256(ownerSession)}, ${identity.profile_id}, now() + interval '30 minutes')`;
      if (login.client_id) {
        await tx`INSERT INTO mcp_oauth_codes (code_hash, client_id, profile_id, redirect_uri, pkce, expires_at)
          VALUES (${sha256(code)}, ${login.client_id}, ${identity.profile_id}, ${login.redirect_uri}, ${login.pkce}, now() + interval '2 minutes')`;
      }
      return true;
    });
    if (!used) { res.status(400).json({ error: "This connection was already used or expired. Start again." }); return; }
    res.clearCookie(loginCookie(id), cookieOptions)
      .cookie(ownerCookie, ownerSession, { ...cookieOptions, maxAge: ownerSeconds * 1000 });
    if (!login.redirect_uri) { res.json({ redirectTo: "/agent" }); return; }
    const redirect = new URL(login.redirect_uri);
    redirect.searchParams.set("code", code);
    if (login.state !== null) redirect.searchParams.set("state", login.state);
    res.json({ redirectTo: redirect.href });
  });
}

function validCallback(value: string) {
  if (value === "cursor://anysphere.cursor-mcp/oauth/callback") return true;
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return !url.username && !url.password && !url.hash &&
    (url.protocol === "https:" || (url.protocol === "http:" && loopback));
}

const tokens = (): OAuthTokens => ({
  access_token: `h4a_${secret()}`, refresh_token: `h4r_${secret()}`,
  token_type: "Bearer", expires_in: accessSeconds, scope,
});

export async function oauthProfile(token?: string): Promise<Profile | undefined> {
  if (!walletProjectId || !token?.startsWith("h4a_") || token.length !== 47) return;
  const [profile] = await sql<Profile[]>`SELECT p.* FROM mcp_oauth_grants g JOIN profiles p ON p.id = g.profile_id
    WHERE g.access_hash = ${sha256(token)} AND g.revoked_at IS NULL
    AND g.access_expires_at > now() AND g.grant_expires_at > now()`;
  return profile;
}

const provider: OAuthServerProvider = {
  clientsStore: {
    async getClient(id) {
      const [row] = await sql`SELECT metadata, secret_enc, secret_iv, secret_tag FROM mcp_oauth_clients WHERE id = ${id}`;
      if (!row) return;
      const client = row.metadata as OAuthClientInformationFull;
      if (row.secret_enc) client.client_secret = open(row.secret_enc, row.secret_iv, row.secret_tag).toString();
      client.client_secret_expires_at = 0; // secrets do not expire; grants and wallet sign-in carry the expiry
      return client;
    },
    async registerClient(client) {
      if (!client.redirect_uris.length || client.redirect_uris.length > 10 || !client.redirect_uris.every(validCallback)) {
        throw new InvalidRequestError("Register an HTTPS, loopback HTTP, or supported native callback.");
      }
      const registered = {
        ...client, client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: client.client_name?.slice(0, 100),
      };
      const { client_secret: clientSecret, ...metadata } = registered;
      const encrypted = clientSecret ? seal(Buffer.from(clientSecret)) : null;
      await sql`INSERT INTO mcp_oauth_clients (id, metadata, secret_enc, secret_iv, secret_tag)
        VALUES (${registered.client_id}, ${sql.json(metadata)}, ${encrypted?.enc ?? null}, ${encrypted?.iv ?? null}, ${encrypted?.tag ?? null})`;
      return registered;
    },
  },
  async authorize(client, params, res) {
    if (!allowedScopes(params.scopes)) throw new InvalidScopeError("Unknown h402 scope.");
    if (!resourceMatches(params.resource)) throw new InvalidRequestError("This server authorizes the h402 MCP resource.");
    if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) throw new InvalidRequestError("An S256 code challenge is required.");
    await startWalletLogin(res, client, params);
  },
  async challengeForAuthorizationCode(client, code) {
    const [row] = await sql`SELECT pkce FROM mcp_oauth_codes
      WHERE code_hash = ${sha256(code)} AND client_id = ${client.client_id} AND expires_at > now()`;
    if (!row) throw new InvalidGrantError("Authorization code expired or already used.");
    return row.pkce;
  },
  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    if (!resourceMatches(resource)) throw new InvalidRequestError("Invalid h402 resource.");
    const issued = tokens();
    await sql.begin(async tx => {
      const [row] = await tx`DELETE FROM mcp_oauth_codes WHERE code_hash = ${sha256(code)}
        AND client_id = ${client.client_id} AND redirect_uri = ${redirectUri ?? ""} AND expires_at > now()
        RETURNING profile_id`;
      if (!row) throw new InvalidGrantError("Authorization code expired, already used, or wrong callback.");
      await tx`INSERT INTO mcp_oauth_grants (id, client_id, profile_id, access_hash, refresh_hash, access_expires_at, grant_expires_at)
        VALUES (${randomUUID()}, ${client.client_id}, ${row.profile_id}, ${sha256(issued.access_token)},
          ${sha256(issued.refresh_token!)}, now() + interval '1 hour', now() + interval '30 days')`;
    });
    return issued;
  },
  async exchangeRefreshToken(client, refresh, scopes, resource) {
    if (!allowedScopes(scopes)) throw new InvalidScopeError("Unknown h402 scope.");
    if (!resourceMatches(resource)) throw new InvalidRequestError("Invalid h402 resource.");
    const issued = tokens();
    const [row] = await sql`UPDATE mcp_oauth_grants
      SET access_hash = ${sha256(issued.access_token)}, refresh_hash = ${sha256(issued.refresh_token!)},
        access_expires_at = now() + interval '1 hour'
      WHERE refresh_hash = ${sha256(refresh)} AND client_id = ${client.client_id} AND revoked_at IS NULL
        AND grant_expires_at > now() RETURNING id`;
    if (!row) throw new InvalidGrantError("Refresh token expired, revoked or already rotated.");
    return issued;
  },
  async verifyAccessToken(token) {
    const [row] = await sql`SELECT client_id, least(access_expires_at, grant_expires_at) AS expires_at
      FROM mcp_oauth_grants WHERE access_hash = ${sha256(token)} AND revoked_at IS NULL
      AND access_expires_at > now() AND grant_expires_at > now()`;
    if (!row) throw new InvalidTokenError("Expired or unknown token.");
    return { token, clientId: row.client_id, scopes: [scope], expiresAt: Math.floor(row.expires_at.getTime() / 1000), resource: resourceUrl };
  },
  async revokeToken(client, request) {
    const hash = sha256(request.token);
    await sql`UPDATE mcp_oauth_grants SET revoked_at = now()
      WHERE client_id = ${client.client_id} AND revoked_at IS NULL AND (access_hash = ${hash} OR refresh_hash = ${hash})`;
  },
};

export function mountOAuth(app: express.Express) {
  if (!walletProjectId) return;
  app.use("/authorize", browserHeaders);
  app.use(mcpAuthRouter({
    provider, issuerUrl: issuer, resourceServerUrl: resourceUrl,
    scopesSupported: [scope], resourceName: "h402 testnet",
    clientRegistrationOptions: { clientIdGeneration: false, clientSecretExpirySeconds: 0 },
  }));
  oauthLoginRoutes(app);
}

/** Delete expired logins, codes, owner sessions and dead grants, so unauthenticated page loads cannot grow the DB. */
export async function purgeExpired() {
  await sql`DELETE FROM mcp_wallet_logins WHERE expires_at < now()`;
  await sql`DELETE FROM mcp_oauth_codes WHERE expires_at < now()`;
  await sql`DELETE FROM mcp_owner_sessions WHERE expires_at < now()`;
  await sql`DELETE FROM mcp_oauth_grants WHERE grant_expires_at < now() OR revoked_at < now() - interval '1 day'`;
}
