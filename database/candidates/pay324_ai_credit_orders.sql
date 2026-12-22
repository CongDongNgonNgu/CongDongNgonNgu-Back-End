-- Candidate only. Apply after pay324_ai_credit.sql in an isolated transaction.
CREATE TABLE ai_credit_packs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 code varchar(64) UNIQUE NOT NULL CHECK(code ~ '^[A-Z][A-Z0-9_-]{0,63}$'),
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 9007199254740991),
 tokens bigint NOT NULL CHECK(tokens BETWEEN 1 AND 9007199254740991),
 active boolean NOT NULL DEFAULT false
);
CREATE TABLE ai_credit_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 pack_id uuid NOT NULL REFERENCES ai_credit_packs(id) ON DELETE RESTRICT,
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 9007199254740991),
 tokens bigint NOT NULL CHECK(tokens BETWEEN 1 AND 9007199254740991),
 currency varchar(3) NOT NULL CHECK(currency='VND'),
 key_hash varchar(64) NOT NULL CHECK(key_hash ~ '^[0-9a-f]{64}$'),
 local_reference varchar(160) NOT NULL UNIQUE,
 provider_reference varchar(200) UNIQUE,
 status varchar(16) NOT NULL CHECK(status IN ('CREATED','PENDING','PAID')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,key_hash),
 UNIQUE(id,user_id,provider_reference,amount_minor,tokens,currency),
 CHECK(status='CREATED' OR provider_reference IS NOT NULL)
);
ALTER TABLE ai_credit_verified_purchases ADD COLUMN order_id uuid NOT NULL UNIQUE;
ALTER TABLE ai_credit_verified_purchases ADD CONSTRAINT ai_credit_purchase_order_fk
 FOREIGN KEY(order_id,user_id,provider_reference,amount_minor,tokens,currency)
 REFERENCES ai_credit_orders(id,user_id,provider_reference,amount_minor,tokens,currency) ON DELETE RESTRICT;

-- Claim bound provider link references across both product types.
-- Historical claims are never removed or reassigned.
CREATE TABLE pay324_link_claims (
 provider_code varchar(32) NOT NULL,
 provider_reference varchar(200) NOT NULL,
 product_kind varchar(16) NOT NULL CHECK(product_kind IN ('MEMBERSHIP','AI_CREDIT')),
 local_id uuid NOT NULL,
 PRIMARY KEY(provider_code,provider_reference)
);
CREATE FUNCTION pay324_claim_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind varchar(16);
DECLARE provider varchar(32);
BEGIN
 IF NEW.provider_reference IS NULL THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='membership_payment_attempts' THEN
   kind := 'MEMBERSHIP'; provider := NEW.provider_code;
   IF provider <> 'payos' THEN RETURN NEW; END IF;
 ELSE
   kind := 'AI_CREDIT'; provider := 'payos';
 END IF;
 INSERT INTO pay324_link_claims(provider_code,provider_reference,product_kind,local_id)
 VALUES(provider,NEW.provider_reference,kind,NEW.id) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM pay324_link_claims c
   WHERE c.provider_code=provider AND c.provider_reference=NEW.provider_reference
     AND c.product_kind=kind AND c.local_id=NEW.id)
 THEN RAISE EXCEPTION 'PAY324_LINK_ALREADY_CLAIMED' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $$;
LOCK TABLE membership_payment_attempts IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO pay324_link_claims(provider_code,provider_reference,product_kind,local_id)
 SELECT provider_code,provider_reference,'MEMBERSHIP',id FROM membership_payment_attempts
 WHERE provider_code='payos' AND provider_reference IS NOT NULL;
CREATE TRIGGER pay324_membership_claim AFTER INSERT OR UPDATE OF provider_reference ON membership_payment_attempts
 FOR EACH ROW EXECUTE FUNCTION pay324_claim_link();
CREATE TRIGGER pay324_credit_claim AFTER INSERT OR UPDATE OF provider_reference ON ai_credit_orders
 FOR EACH ROW EXECUTE FUNCTION pay324_claim_link();
-- Before live dispatch, additionally reserve the numeric provider order code
-- globally, approve catalog administration, and review historical backfill.
