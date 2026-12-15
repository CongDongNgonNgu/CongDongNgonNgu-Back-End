-- PAY-005 candidate. NOT in database/migrations; do not apply to production.
-- Separate provider-verified purchase facts, never membership settlement grants.
CREATE TABLE ai_credit_verified_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_code varchar(32) NOT NULL CHECK (provider_code = 'payos'),
  provider_reference varchar(200) NOT NULL CHECK (length(btrim(provider_reference)) > 0),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  currency varchar(3) NOT NULL CHECK (currency = 'VND'),
  tokens bigint NOT NULL CHECK (tokens BETWEEN 1 AND 9007199254740991),
  settled_at timestamptz NOT NULL,
  UNIQUE (provider_code, provider_reference),
  UNIQUE (id, user_id)
);

CREATE TABLE ai_credit_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  available bigint NOT NULL DEFAULT 0 CHECK (available >= 0),
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  consumed bigint NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  granted bigint NOT NULL DEFAULT 0 CHECK (granted BETWEEN 0 AND 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (available + reserved + consumed = granted)
);

CREATE TABLE ai_credit_grants (
  purchase_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES ai_credit_accounts(user_id) ON DELETE RESTRICT,
  tokens bigint NOT NULL CHECK (tokens BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (purchase_id, user_id) REFERENCES ai_credit_verified_purchases(id, user_id) ON DELETE RESTRICT
);

CREATE TABLE ai_credit_requests (
  user_id uuid NOT NULL REFERENCES ai_credit_accounts(user_id) ON DELETE RESTRICT,
  request_id varchar(200) NOT NULL CHECK (length(btrim(request_id)) > 0),
  reserved_tokens bigint NOT NULL CHECK (reserved_tokens BETWEEN 1 AND 9007199254740991),
  actual_tokens bigint NOT NULL DEFAULT 0 CHECK (actual_tokens >= 0 AND actual_tokens <= reserved_tokens),
  status varchar(16) NOT NULL CHECK (status IN ('RESERVED', 'SETTLED', 'RELEASED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id),
  CHECK (status = 'SETTLED' OR actual_tokens = 0)
);
CREATE INDEX ai_credit_requests_reconciliation_idx ON ai_credit_requests (status, updated_at);
-- A future migration must also bind verified purchases to immutable AI pack orders,
-- enforce cross-product PayOS identity uniqueness, and include a recovery drill.
