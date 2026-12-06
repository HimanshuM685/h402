-- h402 schema. Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS profiles (
  id             bigserial PRIMARY KEY,
  issuer         text NOT NULL,
  subject        text NOT NULL,
  wallet_state   text NOT NULL DEFAULT 'pending' CHECK (wallet_state IN ('pending','creating','ready')),
  creating_at    timestamptz,
  hedera_account text,
  memo           text NOT NULL,
  api_token_hash text UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);

-- Only the signer module reads this table.
CREATE TABLE IF NOT EXISTS wallet_keys (
  profile_id bigint PRIMARY KEY REFERENCES profiles(id),
  enc_key    bytea NOT NULL,
  iv         bytea NOT NULL,
  tag        bytea NOT NULL
);

CREATE TABLE IF NOT EXISTS budgets (
  profile_id   bigint PRIMARY KEY REFERENCES profiles(id),
  limit_atomic bigint NOT NULL,
  spent        bigint NOT NULL DEFAULT 0,
  reserved     bigint NOT NULL DEFAULT 0,
  CHECK (spent >= 0 AND reserved >= 0 AND spent + reserved <= limit_atomic)
);

CREATE TABLE IF NOT EXISTS merchants (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  base_url    text NOT NULL, -- not unique: registering does not prove ownership; the challenge does
  owner_label text NOT NULL DEFAULT 'ours' CHECK (owner_label IN ('ours','outside')),
  challenge   text NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  verified_at timestamptz
);

-- The ENS label a merchant reserved (POST /merchant/ens) before its name is created at verification.
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS ens_label text UNIQUE;

CREATE TABLE IF NOT EXISTS listings (
  id             bigserial PRIMARY KEY,
  merchant_id    bigint NOT NULL REFERENCES merchants(id),
  method         text NOT NULL,
  url            text NOT NULL UNIQUE,
  description    text NOT NULL DEFAULT '',
  price_atomic   bigint,
  pay_to         text,
  input_schema   jsonb,
  output_example jsonb,
  metadata_hash  text,
  version        int NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verifying','active','disabled')),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  search         tsvector GENERATED ALWAYS AS (to_tsvector('english', url || ' ' || description)) STORED
);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS api_token_expires_at timestamptz; -- judge tokens expire; NULL never does
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS public_agent_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS profiles_public_agent_id ON profiles (public_agent_id);
ALTER TABLE listings ADD COLUMN IF NOT EXISTS display_name text;
-- 'bazaar' = imported from the facilitator Bazaar (payable, but no h402 test purchase); see apps/market/src/discovery.ts
ALTER TABLE listings ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'h402' CHECK (source IN ('h402','bazaar'));
CREATE INDEX IF NOT EXISTS listings_search ON listings USING gin(search);

-- Wallet login credentials point to a durable h402 profile. One default agent is
-- provisioned per verified account during testnet onboarding.
CREATE TABLE IF NOT EXISTS wallet_identities (
  account    text PRIMARY KEY,
  profile_id bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS approved_listings (
  profile_id bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  listing_id bigint NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  version    int NOT NULL,
  PRIMARY KEY (profile_id, listing_id)
);

-- Every active endpoint is payable by default; the owner opts out per listing.
CREATE TABLE IF NOT EXISTS blocked_listings (
  profile_id bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  listing_id bigint NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  PRIMARY KEY (profile_id, listing_id)
);

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id       text PRIMARY KEY,
  metadata jsonb NOT NULL
);
ALTER TABLE mcp_oauth_clients ADD COLUMN IF NOT EXISTS secret_enc bytea;
ALTER TABLE mcp_oauth_clients ADD COLUMN IF NOT EXISTS secret_iv bytea;
ALTER TABLE mcp_oauth_clients ADD COLUMN IF NOT EXISTS secret_tag bytea;

CREATE TABLE IF NOT EXISTS mcp_wallet_logins (
  id           uuid PRIMARY KEY,
  browser_hash text NOT NULL,
  expires_at   timestamptz NOT NULL,
  client_id    text REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  redirect_uri text,
  pkce         text,
  state        text
);
CREATE INDEX IF NOT EXISTS mcp_wallet_logins_expiry ON mcp_wallet_logins (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash    text PRIMARY KEY,
  client_id    text NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  profile_id   bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  pkce         text NOT NULL,
  expires_at   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_expiry ON mcp_oauth_codes (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id                 uuid PRIMARY KEY,
  client_id          text NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  profile_id         bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  access_hash        text NOT NULL UNIQUE,
  refresh_hash       text NOT NULL UNIQUE,
  access_expires_at  timestamptz NOT NULL,
  grant_expires_at   timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_profile ON mcp_oauth_grants (profile_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_expiry ON mcp_oauth_grants (grant_expires_at);

CREATE TABLE IF NOT EXISTS mcp_owner_sessions (
  session_hash text PRIMARY KEY,
  profile_id   bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_owner_sessions_expiry ON mcp_owner_sessions (expires_at);

CREATE TABLE IF NOT EXISTS wallet_funding_requests (
  id             uuid PRIMARY KEY,
  profile_id     bigint NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source_account text NOT NULL,
  agent_account  text NOT NULL,
  token          text NOT NULL,
  symbol         text NOT NULL,
  amount         text NOT NULL,
  amount_atomic  bigint NOT NULL CHECK (amount_atomic > 0),
  expires_at     timestamptz NOT NULL,
  association    jsonb,
  transfer       jsonb
);
CREATE INDEX IF NOT EXISTS wallet_funding_requests_profile ON wallet_funding_requests (profile_id, expires_at);

CREATE TABLE IF NOT EXISTS purchases (
  id          text PRIMARY KEY, -- durable purchase id
  profile_id  bigint NOT NULL REFERENCES profiles(id),
  listing_id  bigint NOT NULL REFERENCES listings(id),
  amount      bigint NOT NULL,
  state       text NOT NULL CHECK (state IN ('reserved','signed','settled','failed','released')),
  tx_id       text,
  receipt     jsonb,
  result      jsonb, -- delivered route result, returned on idempotent replay
  attempt     text,  -- owner token of the current attempt; only the owner may move reserved -> signed
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outbox (
  event_id     text PRIMARY KEY,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  seq          bigint,
  consensus_ts text,
  attempts     int NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  last_error   text
);

-- Ledger tagging of counterparties (who paid / who funded).
CREATE TABLE IF NOT EXISTS counterparties (
  account_id text PRIMARY KEY,
  label      text NOT NULL CHECK (label IN ('ours','outside','subsidy_funded')),
  note       text
);

-- Off-chain inference costs (provider-reported USD), for the ledger.
CREATE TABLE IF NOT EXISTS agent_costs (
  id                bigserial PRIMARY KEY,
  ts                timestamptz NOT NULL DEFAULT now(),
  account_id        text NOT NULL,
  kind              text NOT NULL DEFAULT 'inference',
  model             text,
  prompt_tokens     int,
  completion_tokens int,
  cost_usd          numeric(12,6) NOT NULL,
  job_ref           text
);

-- Report agent: each x402 payment funds at most one job (blocks replaying one payment header across parallel requests).
CREATE TABLE IF NOT EXISTS report_jobs (
  payment_key text PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS job_id text;
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS topic text;
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS revenue_usd numeric(12,6);
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS input_cost_usd numeric(12,6);
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS inference_usd numeric(12,6);
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS margin_usd numeric(12,6);
ALTER TABLE report_jobs ADD COLUMN IF NOT EXISTS books jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS report_jobs_job_id ON report_jobs (job_id) WHERE job_id IS NOT NULL;

-- Pack agent (pack.DOMAIN): same per-job books as report_jobs, plus the route that sold it.
CREATE TABLE IF NOT EXISTS pack_jobs (
  payment_key    text PRIMARY KEY,
  kind           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  job_id         text,
  topic          text,
  revenue_usd    numeric(12,6),
  input_cost_usd numeric(12,6),
  inference_usd  numeric(12,6),
  margin_usd     numeric(12,6),
  books          jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS pack_jobs_job_id ON pack_jobs (job_id) WHERE job_id IS NOT NULL;

-- Test purchases our TESTBUYER signed for outside merchants (one row per attempt), summed for the daily cap.
DROP TABLE IF EXISTS test_purchases; -- replaced by test_buys: one row per listing blocked re-verification
CREATE TABLE IF NOT EXISTS test_buys (
  id            bigserial PRIMARY KEY,
  listing_id    bigint NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  amount_atomic numeric NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS test_buys_created ON test_buys (created_at);
ALTER TABLE test_buys ADD COLUMN IF NOT EXISTS pay_to text; -- per-payee share of the daily cap

-- The public URL survives device revocation, disconnects, and wallet login sessions.
CREATE TABLE IF NOT EXISTS local_shares (
  id uuid PRIMARY KEY,
  profile_id bigint NOT NULL REFERENCES profiles(id),
  listing_id bigint UNIQUE NOT NULL REFERENCES listings(id),
  config jsonb NOT NULL,
  device_hash text,
  paused boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  last_online timestamptz,
  healthy boolean NOT NULL DEFAULT false,
  relay_instance uuid,
  last_test timestamptz,
  generation bigint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS local_shares_owner ON local_shares(profile_id);
CREATE TABLE IF NOT EXISTS local_payment_claims (
  payment_key text PRIMARY KEY,
  share_id uuid NOT NULL REFERENCES local_shares(id)
);
ALTER TABLE local_payment_claims ADD COLUMN IF NOT EXISTS settlement_reported_at timestamptz;

-- ENS agent names under ENS_PARENT_NAME (Sepolia). A cache for listing views and the ERC-8004 registration file:
-- identity is always re-read from chain (packages/shared/src/ens.ts).
CREATE TABLE IF NOT EXISTS ens_names (
  pay_to     text PRIMARY KEY,
  label      text UNIQUE NOT NULL,
  name       text NOT NULL,
  resolver   text,
  agent_id   text, -- ERC-8004 IdentityRegistry agentId, once registered
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','retired')),
  tx         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Listings an ENS name may sell: h402-verified, always-on merchant endpoints. A local share (an API on a laptop,
-- temporary) is never one. Read names' listings from here so no query forgets the rule.
CREATE OR REPLACE VIEW merchant_listings AS
  SELECT l.* FROM listings l WHERE l.source = 'h402' AND NOT EXISTS (SELECT 1 FROM local_shares s WHERE s.listing_id = l.id);
-- The merchant whose listings a name sells. Another merchant quoting the same payTo cannot add routes to the name.
ALTER TABLE ens_names ADD COLUMN IF NOT EXISTS merchant_id bigint REFERENCES merchants(id);
-- A name bound to a merchant that never had an always-on listing for its payee (a local share) is unbound, so the
-- next spawn binds it to the always-on merchant instead.
UPDATE ens_names e SET merchant_id = NULL WHERE merchant_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM merchant_listings l WHERE l.merchant_id = e.merchant_id AND l.pay_to = e.pay_to);
UPDATE ens_names e SET merchant_id = (SELECT l.merchant_id FROM merchant_listings l WHERE l.pay_to = e.pay_to
  AND l.status = 'active' ORDER BY l.id LIMIT 1) WHERE e.merchant_id IS NULL;
