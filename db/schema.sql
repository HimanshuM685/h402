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
ALTER TABLE listings ADD COLUMN IF NOT EXISTS display_name text;
CREATE INDEX IF NOT EXISTS listings_search ON listings USING gin(search);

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
