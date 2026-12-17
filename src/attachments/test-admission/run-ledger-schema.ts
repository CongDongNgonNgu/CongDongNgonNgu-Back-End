/** Inert, explicit tooling DDL only. Requires an already reviewed, owned schema.
 * NOT a product migration, installer, startup hook or permission grant. */
export const RUN_LIMITS = Object.freeze({authenticatedRequests:120,anonymousRequests:20,
 ingressBytes:33554432,authenticatedEgressBytes:67108864,anonymousEgressBytes:16777216,processingAttempts:4});
export const SLOT_ROLES = ['ATTACHMENT','UPLOAD_OWNER','REPLAY_OWNER','SOURCE_OBJECT','SOURCE_ATTEMPT',
 'PUT_CLAIM','PROCESSING_OWNER','DERIVATIVE_ATTEMPT','NORMALIZED_OBJECT','THUMBNAIL_OBJECT',
 'CLEANUP_JOB','CLEANUP_OWNER','PUT_SUPERVISION'] as const;
const names=Object.keys(RUN_LIMITS);
const zero=JSON.stringify(Object.fromEntries(names.map(k=>[k,0])));
const maximum=JSON.stringify(RUN_LIMITS);
export const RUN_LEDGER_DDL = `
CREATE TABLE phase30_test_execution.runs (
 run_id uuid PRIMARY KEY CHECK(run_id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 activation_id uuid NOT NULL UNIQUE CHECK(activation_id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 manifest_sha256 text NOT NULL UNIQUE CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 source_sha text NOT NULL CHECK(source_sha ~ '^[a-f0-9]{40}$'),
 service_id text NOT NULL CHECK(service_id='srv-dahnerh594qs73fp3420'),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(), not_before timestamptz NOT NULL,
 activation_control_required boolean NOT NULL DEFAULT false,
 expires_at timestamptz NOT NULL, activated_at timestamptz, boot_id uuid,
 state text NOT NULL DEFAULT 'PREPARED' CHECK(state IN ('PREPARED','ACTIVE','CLOSED','EXPIRED')),
 slot_count integer NOT NULL CHECK(slot_count BETWEEN 1 AND 256),
 candidate_count integer NOT NULL DEFAULT 0 CHECK(candidate_count BETWEEN 0 AND 140),
 request_count integer NOT NULL DEFAULT 0 CHECK(request_count BETWEEN 0 AND 140), preparation_sealed boolean NOT NULL DEFAULT false,
 operation_count integer NOT NULL DEFAULT 0 CHECK(operation_count BETWEEN 0 AND 140),
 edge_count integer NOT NULL DEFAULT 0 CHECK(edge_count BETWEEN 0 AND 140),
 operation_slot_count integer NOT NULL DEFAULT 0 CHECK(operation_slot_count BETWEEN 0 AND 256),
 internal_cleanup_count integer NOT NULL DEFAULT 0 CHECK(internal_cleanup_count BETWEEN 0 AND 12),
 internal_slot_count integer NOT NULL DEFAULT 0 CHECK(internal_slot_count BETWEEN 0 AND 12),
 CHECK((operation_count=0 AND edge_count=0 AND operation_slot_count=0 AND internal_cleanup_count=0 AND internal_slot_count=0) OR
  (operation_count>0 AND request_count>0 AND edge_count>0 AND operation_slot_count+internal_slot_count=slot_count AND internal_slot_count=internal_cleanup_count)),
 CHECK((candidate_count=0)=(request_count=0)),
 limits jsonb NOT NULL, counters jsonb NOT NULL DEFAULT '${zero}'::jsonb,
 recovery_debt boolean NOT NULL DEFAULT false,
 CHECK(expires_at>not_before AND expires_at<=not_before+interval '10 minutes'),
 CHECK(expires_at>issued_at AND not_before<=issued_at+interval '10 minutes'),
 CHECK((state='PREPARED' AND boot_id IS NULL AND activated_at IS NULL) OR
       (state<>'PREPARED' AND boot_id IS NOT NULL AND activated_at IS NOT NULL))
);
CREATE TABLE phase30_test_execution.slots (
 run_id uuid NOT NULL REFERENCES phase30_test_execution.runs(run_id),
 slot_key text NOT NULL CHECK(slot_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
 operation_key text NOT NULL CHECK(operation_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
 role text NOT NULL CHECK(role IN (${SLOT_ROLES.map(x=>"'"+x+"'").join(',')})),
 id uuid NOT NULL UNIQUE CHECK(id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'), attachment_id uuid,
 state text NOT NULL DEFAULT 'AVAILABLE' CHECK(state IN ('AVAILABLE','BURNED','UNCERTAIN','SETTLED')),
 reserved_at timestamptz, PRIMARY KEY(run_id,slot_key),
 CHECK((state='AVAILABLE')=(reserved_at IS NULL))
);

CREATE TABLE phase30_test_execution.request_candidates (
 run_id uuid NOT NULL REFERENCES phase30_test_execution.runs(run_id),
 candidate_key text NOT NULL CHECK(candidate_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
 method text NOT NULL CHECK(method IN ('GET','HEAD','POST','PUT','PATCH','DELETE')),
 path text NOT NULL CHECK(length(path)<=160 AND path ~ '^/api/v1/attachments(/[a-f0-9-]{36}(/(content|preview|finalize|metadata))?)?$'),
 auth_class text NOT NULL CHECK(auth_class IN ('AUTH','ANON')),
 ingress_bytes bigint NOT NULL CHECK(ingress_bytes BETWEEN 0 AND 33554432),
 egress_bytes bigint NOT NULL CHECK(egress_bytes BETWEEN 0 AND 67108864),
 CHECK(auth_class<>'ANON' OR (ingress_bytes=0 AND egress_bytes<=16777216 AND method IN ('GET','HEAD') AND path ~ '/(content|preview)$')),
 PRIMARY KEY(run_id,candidate_key), UNIQUE(run_id,method,path,auth_class)
);
CREATE TABLE phase30_test_execution.request_attempts (
 run_id uuid NOT NULL REFERENCES phase30_test_execution.runs(run_id),
 attempt_key text NOT NULL CHECK(attempt_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'), candidate_key text NOT NULL,
 state text NOT NULL DEFAULT 'AVAILABLE' CHECK(state IN ('AVAILABLE','RESERVED','BOUND')), reserved_at timestamptz, boot_id uuid,
 bound_operation_key text,
 CHECK((state='AVAILABLE' AND reserved_at IS NULL AND boot_id IS NULL AND bound_operation_key IS NULL) OR
  (state='RESERVED' AND reserved_at IS NOT NULL AND boot_id IS NOT NULL AND bound_operation_key IS NULL) OR
  (state='BOUND' AND reserved_at IS NOT NULL AND boot_id IS NOT NULL AND bound_operation_key IS NOT NULL)),
 PRIMARY KEY(run_id,attempt_key), FOREIGN KEY(run_id,candidate_key) REFERENCES phase30_test_execution.request_candidates(run_id,candidate_key)
);
CREATE TABLE phase30_test_execution.bound_operations (
 run_id uuid NOT NULL REFERENCES phase30_test_execution.runs(run_id),
 operation_key text NOT NULL CHECK(operation_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
 attachment_id uuid NOT NULL CHECK(attachment_id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 ingress_bytes bigint NOT NULL CHECK(ingress_bytes BETWEEN 0 AND 33554432),
 egress_bytes bigint NOT NULL CHECK(egress_bytes BETWEEN 0 AND 67108864),
 processing_attempts integer NOT NULL CHECK(processing_attempts IN (0,1)),
 slot_count integer NOT NULL CHECK(slot_count BETWEEN 0 AND 256),
 policy_key text, policy_attempt_key text,
 finalization_mode text CHECK(finalization_mode IN ('PRODUCER','STATUS_ONLY')),
 finalization_format text CHECK(finalization_format IN ('IMAGE','VIDEO')),
 CHECK(finalization_format IS NULL OR (finalization_mode IS NOT NULL AND source_upload_mode IS NULL)),
 source_upload_mode text CHECK(source_upload_mode IN ('CREATE_SOURCE','COMPLETED_REPLAY')),
 CHECK(source_upload_mode IS NULL OR (finalization_mode IS NULL AND policy_key IS NOT NULL AND ingress_bytes BETWEEN 1 AND 4194304 AND egress_bytes=0 AND processing_attempts=0 AND
  ((source_upload_mode='CREATE_SOURCE' AND slot_count=5) OR (source_upload_mode='COMPLETED_REPLAY' AND slot_count=1)))),
 CHECK(finalization_mode IS NULL OR (policy_key IS NOT NULL AND ingress_bytes=0 AND egress_bytes=0 AND
  ((finalization_mode='PRODUCER' AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END) OR
   (finalization_mode='STATUS_ONLY' AND processing_attempts=0 AND slot_count=0)))),
 CHECK((policy_key IS NULL AND policy_attempt_key IS NULL) OR
  (policy_key IS NOT NULL AND policy_attempt_key IS NOT NULL
   AND policy_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$' AND policy_attempt_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$')),
 UNIQUE(run_id,policy_key,policy_attempt_key),
 state text NOT NULL DEFAULT 'AVAILABLE' CHECK(state IN ('AVAILABLE','BOUND')), bound_attempt_key text,
 CHECK((state='AVAILABLE' AND bound_attempt_key IS NULL) OR (state='BOUND' AND bound_attempt_key IS NOT NULL)),
 PRIMARY KEY(run_id,operation_key), UNIQUE(run_id,bound_attempt_key),
 FOREIGN KEY(run_id,bound_attempt_key) REFERENCES phase30_test_execution.request_attempts(run_id,attempt_key)
);
ALTER TABLE phase30_test_execution.request_attempts ADD FOREIGN KEY(run_id,bound_operation_key)
 REFERENCES phase30_test_execution.bound_operations(run_id,operation_key);
CREATE TABLE phase30_test_execution.operation_edges (
 run_id uuid NOT NULL, attempt_key text NOT NULL, operation_key text NOT NULL,
 PRIMARY KEY(run_id,attempt_key,operation_key),
 FOREIGN KEY(run_id,attempt_key) REFERENCES phase30_test_execution.request_attempts(run_id,attempt_key),
 FOREIGN KEY(run_id,operation_key) REFERENCES phase30_test_execution.bound_operations(run_id,operation_key)
);
CREATE TABLE phase30_test_execution.operation_slots (
 run_id uuid NOT NULL, operation_key text NOT NULL, slot_key text NOT NULL,
 PRIMARY KEY(run_id,operation_key,slot_key), UNIQUE(run_id,slot_key),
 FOREIGN KEY(run_id,operation_key) REFERENCES phase30_test_execution.bound_operations(run_id,operation_key),
 FOREIGN KEY(run_id,slot_key) REFERENCES phase30_test_execution.slots(run_id,slot_key)
);
CREATE TABLE phase30_test_execution.internal_cleanup_entries (
 run_id uuid NOT NULL, entry_key text NOT NULL CHECK(entry_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
 kind text NOT NULL CHECK(kind IN ('SOURCE','NORMALIZED','THUMBNAIL')), format text, creator_operation_key text NOT NULL, retirement_operation_key text,
 attachment_id uuid NOT NULL, object_id uuid NOT NULL, attempt_id uuid NOT NULL, claim_id uuid NOT NULL, supervision_id uuid NOT NULL,
 sha256 text CHECK(sha256 ~ '^[a-f0-9]{64}$'),byte_count bigint,job_slot_key text NOT NULL,
 state text NOT NULL DEFAULT 'AVAILABLE' CHECK(state IN ('AVAILABLE','BOUND')),
 retirement_purpose text CHECK(retirement_purpose IN ('UPLOAD_FAILURE','SOURCE_UNFINALIZED_RETIREMENT','FINALIZE_FAILURE','FINALIZE_SOURCE_ORPHAN')),
 executing_operation_key text, proof_kind text CHECK(proof_kind IN ('UNSENT','SETTLED')),lease_owner uuid,attachment_version bigint,object_version bigint,allocated_at timestamptz,
 manifest_sha256 text CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),manifest_byte_count bigint,
 PRIMARY KEY(run_id,entry_key),UNIQUE(run_id,kind,creator_operation_key),UNIQUE(run_id,object_id),UNIQUE(run_id,job_slot_key),
 FOREIGN KEY(run_id,creator_operation_key) REFERENCES phase30_test_execution.bound_operations(run_id,operation_key),
 FOREIGN KEY(run_id,retirement_operation_key) REFERENCES phase30_test_execution.bound_operations(run_id,operation_key),
 FOREIGN KEY(run_id,executing_operation_key) REFERENCES phase30_test_execution.bound_operations(run_id,operation_key),
 FOREIGN KEY(run_id,job_slot_key) REFERENCES phase30_test_execution.slots(run_id,slot_key),
 CHECK((kind='SOURCE' AND format IS NULL AND sha256 IS NOT NULL AND byte_count IS NOT NULL AND byte_count BETWEEN 1 AND 4194304) OR
       (kind='NORMALIZED' AND format IS NOT NULL AND format IN ('TEXT','IMAGE','VIDEO') AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL) OR
       (kind='THUMBNAIL' AND format IS NOT NULL AND format IN ('IMAGE','VIDEO') AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL)),
 CHECK((state='AVAILABLE' AND retirement_purpose IS NULL AND executing_operation_key IS NULL AND proof_kind IS NULL AND lease_owner IS NULL AND attachment_version IS NULL AND object_version IS NULL AND allocated_at IS NULL AND manifest_sha256 IS NULL AND manifest_byte_count IS NULL) OR
       (state='BOUND' AND retirement_purpose IS NOT NULL AND executing_operation_key IS NOT NULL AND proof_kind IS NOT NULL AND lease_owner IS NOT NULL AND attachment_version IS NOT NULL AND object_version IS NOT NULL AND attachment_version>=0 AND object_version>=1 AND allocated_at IS NOT NULL AND manifest_sha256 IS NOT NULL AND manifest_byte_count IS NOT NULL AND
        ((kind='SOURCE' AND manifest_sha256=sha256 AND manifest_byte_count=byte_count) OR (kind IN ('NORMALIZED','THUMBNAIL') AND manifest_byte_count BETWEEN 1 AND CASE WHEN kind='THUMBNAIL' THEN 262144 WHEN format='IMAGE' THEN 4194304 WHEN format='VIDEO' THEN 3145728 ELSE 65536 END))))
);
CREATE FUNCTION phase30_test_execution.request_totals(target uuid, reserved_only boolean) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('authenticatedRequests',count(*) FILTER(WHERE c.auth_class='AUTH'),'anonymousRequests',count(*) FILTER(WHERE c.auth_class='ANON'),
 'ingressBytes',COALESCE(sum(c.ingress_bytes),0),'authenticatedEgressBytes',COALESCE(sum(c.egress_bytes) FILTER(WHERE c.auth_class='AUTH'),0),
 'anonymousEgressBytes',COALESCE(sum(c.egress_bytes) FILTER(WHERE c.auth_class='ANON'),0),
 'processingAttempts',(SELECT COALESCE(sum(o.processing_attempts),0) FROM phase30_test_execution.bound_operations o WHERE o.run_id=target AND o.state='BOUND'))
 FROM phase30_test_execution.request_attempts a JOIN phase30_test_execution.request_candidates c USING(run_id,candidate_key)
 WHERE a.run_id=target AND (NOT reserved_only OR a.state IN ('RESERVED','BOUND'))
$$;

CREATE FUNCTION phase30_test_execution.guard_run() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; maximum jsonb := '${maximum}'::jsonb; now_at timestamptz := clock_timestamp(); planned jsonb;
BEGIN
 IF TG_OP='DELETE' THEN
  -- No proof-backed settlement/purge interface exists in this inert slice.
  RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';
 END IF;
 IF jsonb_typeof(NEW.limits)<>'object' OR jsonb_typeof(NEW.counters)<>'object'
  OR (SELECT count(*) FROM jsonb_object_keys(NEW.limits))<>6
  OR (SELECT count(*) FROM jsonb_object_keys(NEW.counters))<>6 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 FOR k IN SELECT jsonb_object_keys(maximum) LOOP
  IF NOT (NEW.limits ? k AND NEW.counters ? k)
   OR jsonb_typeof(NEW.limits->k)<>'number' OR jsonb_typeof(NEW.counters->k)<>'number'
   OR NEW.limits->>k !~ '^[0-9]+$' OR NEW.counters->>k !~ '^[0-9]+$'
   OR (NEW.limits->>k)::numeric<1 OR (NEW.limits->>k)::numeric>(maximum->>k)::numeric
   OR (NEW.counters->>k)::numeric>(NEW.limits->>k)::numeric THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 END LOOP;
 IF TG_OP='INSERT' THEN
  NEW.issued_at:=now_at;
  IF NEW.state<>'PREPARED' OR NEW.preparation_sealed OR NEW.counters<>'${zero}'::jsonb OR NEW.recovery_debt THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 ELSE
  IF ROW(NEW.run_id,NEW.activation_id,NEW.manifest_sha256,NEW.source_sha,NEW.service_id,NEW.issued_at,NEW.not_before,NEW.expires_at,NEW.limits,NEW.slot_count,NEW.candidate_count,NEW.request_count,NEW.operation_count,NEW.edge_count,NEW.operation_slot_count,NEW.activation_control_required,NEW.internal_cleanup_count,NEW.internal_slot_count)
   IS DISTINCT FROM ROW(OLD.run_id,OLD.activation_id,OLD.manifest_sha256,OLD.source_sha,OLD.service_id,OLD.issued_at,OLD.not_before,OLD.expires_at,OLD.limits,OLD.slot_count,OLD.candidate_count,OLD.request_count,OLD.operation_count,OLD.edge_count,OLD.operation_slot_count,OLD.activation_control_required,OLD.internal_cleanup_count,OLD.internal_slot_count)
   OR (OLD.recovery_debt AND NOT NEW.recovery_debt) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  FOR k IN SELECT jsonb_object_keys(maximum) LOOP
   IF (NEW.counters->>k)::numeric<(OLD.counters->>k)::numeric THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  END LOOP;

  IF OLD.preparation_sealed AND NOT NEW.preparation_sealed THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  IF NEW.preparation_sealed<>OLD.preparation_sealed THEN
   IF OLD.state<>'PREPARED' OR NEW.state<>'PREPARED'
    OR (SELECT count(*) FROM phase30_test_execution.slots WHERE run_id=NEW.run_id)<>NEW.slot_count
    OR (SELECT count(*) FROM phase30_test_execution.request_candidates WHERE run_id=NEW.run_id)<>NEW.candidate_count
    OR (SELECT count(*) FROM phase30_test_execution.request_attempts WHERE run_id=NEW.run_id)<>NEW.request_count
    OR EXISTS(SELECT 1 FROM phase30_test_execution.request_candidates c WHERE c.run_id=NEW.run_id AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.request_attempts a WHERE a.run_id=c.run_id AND a.candidate_key=c.candidate_key))
   THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
   IF (SELECT count(*) FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id)<>NEW.operation_count
    OR (SELECT count(*) FROM phase30_test_execution.operation_edges WHERE run_id=NEW.run_id)<>NEW.edge_count
    OR (SELECT count(*) FROM phase30_test_execution.operation_slots WHERE run_id=NEW.run_id)<>NEW.operation_slot_count
    OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries WHERE run_id=NEW.run_id)<>NEW.internal_cleanup_count
    OR EXISTS(SELECT 1 FROM phase30_test_execution.internal_cleanup_entries i JOIN phase30_test_execution.operation_slots m ON m.run_id=i.run_id AND m.slot_key=i.job_slot_key WHERE i.run_id=NEW.run_id)
    OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries WHERE run_id=NEW.run_id AND kind='SOURCE')>4
    OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries WHERE run_id=NEW.run_id AND kind='NORMALIZED')>4
    OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries WHERE run_id=NEW.run_id AND kind='THUMBNAIL')>4
    OR EXISTS(SELECT 1 FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=NEW.run_id AND
      ((i.kind='SOURCE' AND i.retirement_operation_key IS NOT NULL AND (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries n WHERE n.run_id=i.run_id AND n.kind='NORMALIZED' AND n.creator_operation_key=i.retirement_operation_key AND n.attachment_id=i.attachment_id)<>1)
       OR (i.kind IN ('NORMALIZED','THUMBNAIL') AND (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries u WHERE u.run_id=i.run_id AND u.kind='SOURCE' AND u.retirement_operation_key=i.creator_operation_key AND u.attachment_id=i.attachment_id)<>1)))
    OR (SELECT count(*) FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND finalization_format='VIDEO' AND finalization_mode='PRODUCER')>1
    -- Every tagged IMAGE/VIDEO producer is executable only with all three exact prelisted jobs.
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format IN ('IMAGE','VIDEO') AND o.finalization_mode='PRODUCER' AND
      ((SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='SOURCE' AND i.retirement_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1
       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='NORMALIZED' AND i.format=o.finalization_format AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1
       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='THUMBNAIL' AND i.format=o.finalization_format AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.internal_cleanup_entries n JOIN phase30_test_execution.internal_cleanup_entries t ON t.run_id=n.run_id AND t.creator_operation_key=n.creator_operation_key AND t.kind='THUMBNAIL'
      WHERE n.run_id=NEW.run_id AND n.kind='NORMALIZED' AND n.format IN ('IMAGE','VIDEO') AND
       (t.format<>n.format OR t.attachment_id<>n.attachment_id OR t.attempt_id<>n.attempt_id OR t.claim_id=n.claim_id OR t.supervision_id=n.supervision_id))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND
     ((SELECT count(*) FROM phase30_test_execution.operation_slots m WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key)<>o.slot_count
      OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.operation_edges e WHERE e.run_id=o.run_id AND e.operation_key=o.operation_key)))
    -- Explicit producer/status metadata is declaration only; sealing completes its immutable family.
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_mode IS NOT NULL
     GROUP BY o.policy_key HAVING count(*) FILTER(WHERE o.finalization_mode='PRODUCER')<>1
      OR (min(o.finalization_format) IS NULL AND count(*) FILTER(WHERE o.finalization_mode='STATUS_ONLY')<1)
      OR min(o.operation_key COLLATE "C") IS DISTINCT FROM min(o.operation_key COLLATE "C") FILTER(WHERE o.finalization_mode='PRODUCER'))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_mode='PRODUCER' AND o.finalization_format IS NULL AND
     ((SELECT count(*) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key AND s.attachment_id=o.attachment_id
        AND s.role IN ('PROCESSING_OWNER','DERIVATIVE_ATTEMPT','NORMALIZED_OBJECT','PUT_CLAIM','PUT_SUPERVISION'))<>5
      OR (SELECT count(DISTINCT s.role) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key)<>5))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format IN ('IMAGE','VIDEO') AND o.finalization_mode='PRODUCER' AND
     (SELECT array_agg(s.role ORDER BY s.role COLLATE "C") FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key AND s.attachment_id=o.attachment_id)
      IS DISTINCT FROM ARRAY['DERIVATIVE_ATTEMPT','NORMALIZED_OBJECT','PROCESSING_OWNER','PUT_CLAIM','PUT_CLAIM','PUT_SUPERVISION','PUT_SUPERVISION','THUMBNAIL_OBJECT']::text[])
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.source_upload_mode IS NOT NULL
     GROUP BY o.policy_key HAVING count(*) FILTER(WHERE o.source_upload_mode='CREATE_SOURCE')<>1
      OR count(*) FILTER(WHERE o.source_upload_mode='COMPLETED_REPLAY')<1
      OR min(o.operation_key COLLATE "C") IS DISTINCT FROM min(o.operation_key COLLATE "C") FILTER(WHERE o.source_upload_mode='CREATE_SOURCE'))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.source_upload_mode='CREATE_SOURCE' AND
     ((SELECT count(*) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key AND s.attachment_id=o.attachment_id
        AND s.role IN ('UPLOAD_OWNER','SOURCE_OBJECT','SOURCE_ATTEMPT','PUT_CLAIM','PUT_SUPERVISION'))<>5
      OR (SELECT count(DISTINCT s.role) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key)<>5))
    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.source_upload_mode='COMPLETED_REPLAY' AND
      NOT EXISTS(SELECT 1 FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key)
       WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key AND s.attachment_id=o.attachment_id AND s.role='REPLAY_OWNER'))
    OR (SELECT COALESCE(sum(w.maximum),0) FROM (
      SELECT max(o.processing_attempts) maximum FROM phase30_test_execution.operation_edges e
      JOIN phase30_test_execution.bound_operations o USING(run_id,operation_key)
      WHERE e.run_id=NEW.run_id GROUP BY e.attempt_key) w)>(NEW.limits->>'processingAttempts')::numeric
   THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
   planned:=phase30_test_execution.request_totals(NEW.run_id,false);
   FOR k IN SELECT jsonb_object_keys(maximum) LOOP
    IF (planned->>k)::numeric>(NEW.limits->>k)::numeric THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
   END LOOP;
  END IF;
  IF NEW.request_count>0 AND NEW.counters<>phase30_test_execution.request_totals(NEW.run_id,true) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;

  IF OLD.state='PREPARED' AND NEW.state='ACTIVE' THEN
   IF NEW.activation_control_required THEN
    -- Legacy proof mode never references the separate optional control table.
    PERFORM 1 FROM phase30_test_execution.activation_controls c WHERE c.run_id=NEW.run_id FOR UPDATE;
    now_at:=clock_timestamp();
    IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.activation_controls c WHERE c.run_id=NEW.run_id
     AND c.state='CONSUMED' AND c.consumed_at IS NOT NULL AND c.branch='dev'
     AND ROW(c.activation_id,c.source_sha,c.manifest_sha256,c.service_id,c.boot_id,c.not_before,c.expires_at)
      IS NOT DISTINCT FROM ROW(NEW.activation_id,NEW.source_sha,NEW.manifest_sha256,NEW.service_id,NEW.boot_id,NEW.not_before,NEW.expires_at)
     AND (c.receipt->>'observedAt')::timestamptz<=now_at
     AND now_at-(c.receipt->>'observedAt')::timestamptz<=interval '5 minutes')
    THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
   END IF;
   IF NOT NEW.preparation_sealed OR now_at<NEW.not_before OR now_at>=NEW.expires_at OR NEW.boot_id IS NULL
    OR (SELECT count(*) FROM phase30_test_execution.slots WHERE run_id=NEW.run_id)<>NEW.slot_count THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
   NEW.activated_at:=now_at;
  ELSE
   IF ROW(NEW.boot_id,NEW.activated_at) IS DISTINCT FROM ROW(OLD.boot_id,OLD.activated_at)
    OR NOT (NEW.state=OLD.state OR (OLD.state='ACTIVE' AND NEW.state IN ('CLOSED','EXPIRED')))
    OR (NEW.state='EXPIRED' AND now_at<NEW.expires_at) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  END IF;
  IF NEW.counters<>OLD.counters AND (OLD.state<>'ACTIVE' OR NEW.state<>'ACTIVE' OR now_at<NEW.not_before OR now_at>=NEW.expires_at) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_run BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.runs
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_run();
CREATE FUNCTION phase30_test_execution.guard_slot() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE; now_at timestamptz:=clock_timestamp(); internal_burn boolean;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 IF TG_OP='INSERT' THEN
  IF parent.state<>'PREPARED' OR parent.preparation_sealed OR now_at>=parent.expires_at OR NEW.state<>'AVAILABLE' OR NEW.reserved_at IS NOT NULL
   OR (SELECT count(*) FROM phase30_test_execution.slots WHERE run_id=NEW.run_id)>=parent.slot_count THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 ELSE
  SELECT EXISTS(SELECT 1 FROM phase30_test_execution.internal_cleanup_entries i JOIN phase30_test_execution.bound_operations o ON o.run_id=i.run_id AND o.operation_key=i.executing_operation_key JOIN phase30_test_execution.request_attempts a ON a.run_id=o.run_id AND a.attempt_key=o.bound_attempt_key
   WHERE i.run_id=NEW.run_id AND i.job_slot_key=NEW.slot_key AND i.entry_key=NEW.operation_key AND i.attachment_id=NEW.attachment_id AND i.state='BOUND' AND i.proof_kind IN ('UNSENT','SETTLED') AND i.allocated_at IS NOT NULL AND o.state='BOUND' AND a.state='BOUND' AND a.bound_operation_key=o.operation_key AND a.boot_id=parent.boot_id AND parent.activation_control_required AND parent.preparation_sealed AND parent.state<>'PREPARED' AND NEW.role='CLEANUP_JOB') INTO internal_burn;
  IF ROW(NEW.run_id,NEW.slot_key,NEW.operation_key,NEW.role,NEW.id,NEW.attachment_id)
   IS DISTINCT FROM ROW(OLD.run_id,OLD.slot_key,OLD.operation_key,OLD.role,OLD.id,OLD.attachment_id)
   OR NOT (OLD.state='AVAILABLE' AND NEW.state='BURNED') OR (NOT internal_burn AND parent.state<>'ACTIVE')
   OR (NOT internal_burn AND parent.request_count>0 AND NOT EXISTS(
    SELECT 1 FROM phase30_test_execution.operation_slots m
    JOIN phase30_test_execution.bound_operations o USING(run_id,operation_key)
    JOIN phase30_test_execution.request_attempts a ON a.run_id=o.run_id AND a.attempt_key=o.bound_attempt_key
    WHERE m.run_id=NEW.run_id AND m.slot_key=NEW.slot_key AND o.operation_key=NEW.operation_key
     AND o.attachment_id=NEW.attachment_id AND o.state='BOUND' AND a.state='BOUND'
     AND a.bound_operation_key=o.operation_key AND a.boot_id=parent.boot_id))
   OR (NOT internal_burn AND (now_at<parent.not_before OR now_at>=parent.expires_at)) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  NEW.reserved_at:=now_at;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_slot BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.slots
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_slot();
CREATE FUNCTION phase30_test_execution.refuse_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END $$;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.runs
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.slots
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();

CREATE FUNCTION phase30_test_execution.guard_request_candidate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 IF NOT FOUND OR parent.state<>'PREPARED' OR parent.preparation_sealed OR clock_timestamp()>=parent.expires_at
  OR (SELECT count(*) FROM phase30_test_execution.request_candidates WHERE run_id=NEW.run_id)>=parent.candidate_count
 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_request_candidate BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.request_candidates
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_request_candidate();
CREATE FUNCTION phase30_test_execution.guard_request_attempt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE; now_at timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 IF TG_OP='INSERT' THEN
  IF parent.state<>'PREPARED' OR parent.preparation_sealed OR now_at>=parent.expires_at OR NEW.state<>'AVAILABLE' OR NEW.reserved_at IS NOT NULL OR NEW.boot_id IS NOT NULL OR NEW.bound_operation_key IS NOT NULL
   OR (SELECT count(*) FROM phase30_test_execution.request_attempts WHERE run_id=NEW.run_id)>=parent.request_count THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 ELSE
  IF ROW(NEW.run_id,NEW.attempt_key,NEW.candidate_key) IS DISTINCT FROM ROW(OLD.run_id,OLD.attempt_key,OLD.candidate_key)
   OR NEW.boot_id IS DISTINCT FROM parent.boot_id OR parent.state<>'ACTIVE' OR NOT parent.preparation_sealed
   OR now_at<parent.not_before OR now_at>=parent.expires_at THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  IF OLD.state='AVAILABLE' AND NEW.state='RESERVED' AND NEW.bound_operation_key IS NULL THEN
   NEW.reserved_at:=now_at;
  ELSIF OLD.state='RESERVED' AND NEW.state='BOUND' THEN
   IF NEW.reserved_at IS DISTINCT FROM OLD.reserved_at OR NEW.boot_id IS DISTINCT FROM OLD.boot_id
    OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.operation_edges e
     JOIN phase30_test_execution.bound_operations o USING(run_id,operation_key)
     JOIN phase30_test_execution.request_candidates c ON c.run_id=NEW.run_id AND c.candidate_key=NEW.candidate_key
     WHERE e.run_id=NEW.run_id AND e.attempt_key=NEW.attempt_key AND e.operation_key=NEW.bound_operation_key
      AND o.state='AVAILABLE' AND o.ingress_bytes<=c.ingress_bytes AND o.egress_bytes<=c.egress_bytes
      AND (c.auth_class<>'ANON' OR o.processing_attempts=0)) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
  ELSE RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_request_attempt BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.request_attempts
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_request_attempt();
CREATE FUNCTION phase30_test_execution.charge_request_attempt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE phase30_test_execution.runs SET counters=phase30_test_execution.request_totals(NEW.run_id,true) WHERE run_id=NEW.run_id;
 RETURN NEW;
END $$;
CREATE TRIGGER charge_request_attempt AFTER UPDATE ON phase30_test_execution.request_attempts
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.charge_request_attempt();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.request_candidates
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.request_attempts
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
-- Tooling-only bindings: run-first locks and deferred checks reject partial commits.
CREATE FUNCTION phase30_test_execution.guard_bound_operation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE; now_at timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 IF TG_OP='INSERT' THEN
  IF parent.state<>'PREPARED' OR parent.preparation_sealed OR now_at>=parent.expires_at
   OR NEW.state<>'AVAILABLE' OR NEW.bound_attempt_key IS NOT NULL
   OR (SELECT count(*) FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id)>=parent.operation_count
   OR ((NEW.finalization_mode IS NOT NULL OR NEW.source_upload_mode IS NOT NULL) AND NOT parent.activation_control_required)
   OR (NEW.policy_key IS NOT NULL AND EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o
    WHERE o.run_id=NEW.run_id AND o.policy_key=NEW.policy_key AND
     (ROW(o.attachment_id,o.ingress_bytes,o.egress_bytes) IS DISTINCT FROM ROW(NEW.attachment_id,NEW.ingress_bytes,NEW.egress_bytes)
      OR ((o.finalization_mode IS NULL) IS DISTINCT FROM (NEW.finalization_mode IS NULL))
      OR o.finalization_format IS DISTINCT FROM NEW.finalization_format
      OR ((o.source_upload_mode IS NULL) IS DISTINCT FROM (NEW.source_upload_mode IS NULL))
      OR (NEW.finalization_mode IS NULL AND o.processing_attempts<>NEW.processing_attempts))))
   OR NEW.ingress_bytes>(parent.limits->>'ingressBytes')::numeric
   OR NEW.egress_bytes>GREATEST((parent.limits->>'authenticatedEgressBytes')::numeric,(parent.limits->>'anonymousEgressBytes')::numeric)
  THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 ELSE
  IF ROW(NEW.run_id,NEW.operation_key,NEW.attachment_id,NEW.ingress_bytes,NEW.egress_bytes,NEW.processing_attempts,NEW.slot_count,NEW.policy_key,NEW.policy_attempt_key,NEW.finalization_mode,NEW.source_upload_mode,NEW.finalization_format)
   IS DISTINCT FROM ROW(OLD.run_id,OLD.operation_key,OLD.attachment_id,OLD.ingress_bytes,OLD.egress_bytes,OLD.processing_attempts,OLD.slot_count,OLD.policy_key,OLD.policy_attempt_key,OLD.finalization_mode,OLD.source_upload_mode,OLD.finalization_format)
   OR OLD.state<>'AVAILABLE' OR NEW.state<>'BOUND' OR OLD.bound_attempt_key IS NOT NULL
   OR (NEW.finalization_mode='STATUS_ONLY' AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations p
    WHERE p.run_id=NEW.run_id AND p.policy_key=NEW.policy_key AND p.finalization_mode='PRODUCER' AND p.state='BOUND'))
   OR (NEW.source_upload_mode='COMPLETED_REPLAY' AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations p
    WHERE p.run_id=NEW.run_id AND p.policy_key=NEW.policy_key AND p.source_upload_mode='CREATE_SOURCE' AND p.state='BOUND'))
   OR parent.state<>'ACTIVE' OR NOT parent.preparation_sealed OR now_at<parent.not_before OR now_at>=parent.expires_at
   OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.request_attempts a
    JOIN phase30_test_execution.operation_edges e ON e.run_id=a.run_id AND e.attempt_key=a.attempt_key
    WHERE a.run_id=NEW.run_id AND a.attempt_key=NEW.bound_attempt_key AND a.state='BOUND'
     AND a.bound_operation_key=NEW.operation_key AND a.boot_id=parent.boot_id AND e.operation_key=NEW.operation_key)
  THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_bound_operation BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.bound_operations
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_bound_operation();
CREATE FUNCTION phase30_test_execution.charge_bound_operation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE phase30_test_execution.runs SET counters=phase30_test_execution.request_totals(NEW.run_id,true),
  recovery_debt=recovery_debt OR NEW.slot_count>0 WHERE run_id=NEW.run_id;
 RETURN NEW;
END $$;
CREATE TRIGGER charge_bound_operation AFTER UPDATE ON phase30_test_execution.bound_operations
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.charge_bound_operation();
CREATE FUNCTION phase30_test_execution.guard_operation_edge() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 IF NOT FOUND OR parent.state<>'PREPARED' OR parent.preparation_sealed OR clock_timestamp()>=parent.expires_at
  OR (SELECT count(*) FROM phase30_test_execution.operation_edges WHERE run_id=NEW.run_id)>=parent.edge_count
  OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o
   JOIN phase30_test_execution.request_attempts a ON a.run_id=o.run_id AND a.attempt_key=NEW.attempt_key
   JOIN phase30_test_execution.request_candidates c ON c.run_id=a.run_id AND c.candidate_key=a.candidate_key
   WHERE o.run_id=NEW.run_id AND o.operation_key=NEW.operation_key
    AND o.ingress_bytes<=c.ingress_bytes AND o.egress_bytes<=c.egress_bytes
    AND (c.auth_class<>'ANON' OR o.processing_attempts=0)
    AND (o.finalization_mode IS NULL OR (c.auth_class='AUTH' AND c.method='POST'
     AND c.path='/api/v1/attachments/'||o.attachment_id::text||'/finalize' AND c.ingress_bytes=0 AND c.egress_bytes=0))
    AND (o.source_upload_mode IS NULL OR (c.auth_class='AUTH' AND c.method='PUT'
     AND c.path='/api/v1/attachments/'||o.attachment_id::text||'/content' AND c.egress_bytes=0)))
 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_operation_edge BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.operation_edges
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_operation_edge();
CREATE FUNCTION phase30_test_execution.guard_operation_slot() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 IF NOT FOUND OR parent.state<>'PREPARED' OR parent.preparation_sealed OR clock_timestamp()>=parent.expires_at
  OR (SELECT count(*) FROM phase30_test_execution.operation_slots WHERE run_id=NEW.run_id)>=parent.operation_slot_count
  OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o
   JOIN phase30_test_execution.slots s ON s.run_id=o.run_id AND s.operation_key=o.operation_key AND s.attachment_id=o.attachment_id
   WHERE o.run_id=NEW.run_id AND o.operation_key=NEW.operation_key AND s.slot_key=NEW.slot_key
    AND (SELECT count(*) FROM phase30_test_execution.operation_slots m WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key)<o.slot_count)
 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_operation_slot BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.operation_slots
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_operation_slot();
CREATE FUNCTION phase30_test_execution.check_binding_consistency() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM phase30_test_execution.request_attempts a
  LEFT JOIN phase30_test_execution.bound_operations o ON o.run_id=a.run_id AND o.operation_key=a.bound_operation_key
  WHERE a.run_id=NEW.run_id AND a.state='BOUND'
   AND (o.operation_key IS NULL OR o.state<>'BOUND' OR o.bound_attempt_key IS DISTINCT FROM a.attempt_key))
  OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o
   LEFT JOIN phase30_test_execution.request_attempts a ON a.run_id=o.run_id AND a.attempt_key=o.bound_attempt_key
   JOIN phase30_test_execution.runs r ON r.run_id=o.run_id
   WHERE o.run_id=NEW.run_id AND o.state='BOUND' AND
    (a.attempt_key IS NULL OR a.state<>'BOUND' OR a.bound_operation_key IS DISTINCT FROM o.operation_key
     OR a.boot_id IS DISTINCT FROM r.boot_id OR (o.slot_count>0 AND NOT r.recovery_debt)
     OR (SELECT count(*) FROM phase30_test_execution.operation_slots m
      JOIN phase30_test_execution.slots s USING(run_id,slot_key)
      WHERE m.run_id=o.run_id AND m.operation_key=o.operation_key AND s.state='BURNED')<>o.slot_count))
 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_binding_consistency AFTER INSERT OR UPDATE ON phase30_test_execution.request_attempts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.check_binding_consistency();
CREATE CONSTRAINT TRIGGER check_binding_consistency AFTER INSERT OR UPDATE ON phase30_test_execution.bound_operations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.check_binding_consistency();
CREATE CONSTRAINT TRIGGER check_binding_consistency AFTER INSERT OR UPDATE ON phase30_test_execution.slots
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.check_binding_consistency();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.bound_operations
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.operation_edges
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.operation_slots
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE FUNCTION phase30_test_execution.guard_internal_cleanup() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent phase30_test_execution.runs%ROWTYPE; creator phase30_test_execution.bound_operations%ROWTYPE; owner_role text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
 SELECT * INTO parent FROM phase30_test_execution.runs WHERE run_id=NEW.run_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.run_id,NEW.entry_key,NEW.kind,NEW.format,NEW.creator_operation_key,NEW.retirement_operation_key,NEW.attachment_id,NEW.object_id,NEW.attempt_id,NEW.claim_id,NEW.supervision_id,NEW.sha256,NEW.byte_count,NEW.job_slot_key)
   IS DISTINCT FROM ROW(OLD.run_id,OLD.entry_key,OLD.kind,OLD.format,OLD.creator_operation_key,OLD.retirement_operation_key,OLD.attachment_id,OLD.object_id,OLD.attempt_id,OLD.claim_id,OLD.supervision_id,OLD.sha256,OLD.byte_count,OLD.job_slot_key)
   OR OLD.state<>'AVAILABLE' OR NEW.state<>'BOUND' OR NOT parent.activation_control_required OR NOT parent.preparation_sealed OR parent.state='PREPARED'
   OR NEW.proof_kind IS NULL OR NEW.retirement_purpose IS NULL OR NEW.executing_operation_key IS NULL OR NEW.lease_owner IS NULL OR NEW.attachment_version IS NULL OR NEW.object_version IS NULL OR NEW.attachment_version<0 OR NEW.object_version<1 OR NEW.allocated_at IS NOT NULL OR NEW.manifest_sha256 IS NULL OR NEW.manifest_byte_count IS NULL
  THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
  IF NEW.kind='SOURCE' AND NEW.retirement_purpose='UPLOAD_FAILURE' AND NEW.executing_operation_key=NEW.creator_operation_key THEN owner_role:='UPLOAD_OWNER';
  ELSIF NEW.kind='SOURCE' AND NEW.retirement_purpose='SOURCE_UNFINALIZED_RETIREMENT' AND NEW.retirement_operation_key IS NOT NULL AND NEW.executing_operation_key=NEW.creator_operation_key AND NEW.proof_kind='SETTLED' AND (parent.state='CLOSED' OR clock_timestamp()>=parent.expires_at) THEN owner_role:='UPLOAD_OWNER';
  ELSIF NEW.kind='SOURCE' AND NEW.retirement_purpose IN ('FINALIZE_FAILURE','FINALIZE_SOURCE_ORPHAN') AND NEW.retirement_operation_key IS NOT NULL AND NEW.executing_operation_key=NEW.retirement_operation_key AND NEW.proof_kind='SETTLED' THEN owner_role:='PROCESSING_OWNER';
  ELSIF NEW.kind IN ('NORMALIZED','THUMBNAIL') AND NEW.retirement_purpose='FINALIZE_FAILURE' AND NEW.executing_operation_key=NEW.creator_operation_key THEN owner_role:='PROCESSING_OWNER';
  ELSE RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
  IF NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o JOIN phase30_test_execution.request_attempts a ON a.run_id=o.run_id AND a.attempt_key=o.bound_attempt_key
   WHERE o.run_id=NEW.run_id AND o.operation_key=NEW.executing_operation_key AND o.state='BOUND' AND o.attachment_id=NEW.attachment_id AND a.state='BOUND' AND a.bound_operation_key=o.operation_key AND a.boot_id=parent.boot_id)
   OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.slots s JOIN phase30_test_execution.operation_slots m USING(run_id,slot_key) WHERE m.run_id=NEW.run_id AND m.operation_key=NEW.executing_operation_key AND s.attachment_id=NEW.attachment_id AND s.role=owner_role AND s.id=NEW.lease_owner AND s.state='BURNED')
  THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
  NEW.allocated_at:=clock_timestamp();RETURN NEW;
 END IF;
 IF parent.state<>'PREPARED' OR parent.preparation_sealed OR NOT parent.activation_control_required OR clock_timestamp()>=parent.expires_at OR NEW.state<>'AVAILABLE' OR NEW.proof_kind IS NOT NULL OR NEW.retirement_purpose IS NOT NULL OR NEW.executing_operation_key IS NOT NULL OR NEW.lease_owner IS NOT NULL OR NEW.attachment_version IS NOT NULL OR NEW.object_version IS NOT NULL OR NEW.allocated_at IS NOT NULL OR NEW.manifest_sha256 IS NOT NULL OR NEW.manifest_byte_count IS NOT NULL
  OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries WHERE run_id=NEW.run_id)>=parent.internal_cleanup_count THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
 SELECT * INTO creator FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND operation_key=NEW.creator_operation_key;
 IF NOT FOUND OR creator.attachment_id<>NEW.attachment_id OR creator.processing_attempts<>(CASE WHEN NEW.kind='SOURCE' THEN 0 ELSE 1 END) OR creator.slot_count<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END)
  OR (NEW.kind<>'SOURCE' AND creator.finalization_format IS DISTINCT FROM (CASE WHEN NEW.format IN ('IMAGE','VIDEO') THEN NEW.format ELSE NULL::text END))
  OR (NEW.kind='SOURCE' AND creator.ingress_bytes<NEW.byte_count) OR (NEW.kind IN ('NORMALIZED','THUMBNAIL') AND creator.ingress_bytes<>0)
  OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND operation_key=NEW.entry_key)
  OR NOT EXISTS(SELECT 1 FROM phase30_test_execution.slots s WHERE s.run_id=NEW.run_id AND s.slot_key=NEW.job_slot_key AND s.operation_key=NEW.entry_key AND s.attachment_id=NEW.attachment_id AND s.role='CLEANUP_JOB' AND s.state='AVAILABLE')
  OR EXISTS(SELECT 1 FROM phase30_test_execution.operation_slots WHERE run_id=NEW.run_id AND slot_key=NEW.job_slot_key)
  OR (SELECT count(*) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=NEW.run_id AND m.operation_key=NEW.creator_operation_key AND s.attachment_id=NEW.attachment_id AND ((NEW.kind='SOURCE' AND s.role='UPLOAD_OWNER') OR (NEW.kind IN ('NORMALIZED','THUMBNAIL') AND s.role='PROCESSING_OWNER') OR (s.role=CASE WHEN NEW.kind='SOURCE' THEN 'SOURCE_OBJECT' WHEN NEW.kind='THUMBNAIL' THEN 'THUMBNAIL_OBJECT' ELSE 'NORMALIZED_OBJECT' END AND s.id=NEW.object_id) OR (s.role=CASE WHEN NEW.kind='SOURCE' THEN 'SOURCE_ATTEMPT' ELSE 'DERIVATIVE_ATTEMPT' END AND s.id=NEW.attempt_id) OR (s.role='PUT_CLAIM' AND s.id=NEW.claim_id) OR (s.role='PUT_SUPERVISION' AND s.id=NEW.supervision_id)))<>5
  OR (SELECT count(DISTINCT s.role) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=NEW.run_id AND m.operation_key=NEW.creator_operation_key)<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format IN ('IMAGE','VIDEO') THEN 6 ELSE 5 END)
 THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
 IF NEW.retirement_operation_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND operation_key=NEW.retirement_operation_key AND attachment_id=NEW.attachment_id AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END AND (finalization_format IS DISTINCT FROM 'VIDEO' OR NEW.byte_count<=3145728)) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_internal_cleanup BEFORE INSERT OR UPDATE OR DELETE ON phase30_test_execution.internal_cleanup_entries FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.guard_internal_cleanup();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON phase30_test_execution.internal_cleanup_entries FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.refuse_truncate();
CREATE FUNCTION phase30_test_execution.check_internal_cleanup_consistency() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM phase30_test_execution.internal_cleanup_entries i JOIN phase30_test_execution.slots s ON s.run_id=i.run_id AND s.slot_key=i.job_slot_key WHERE i.run_id=NEW.run_id AND ((i.state='AVAILABLE' AND s.state<>'AVAILABLE') OR (i.state='BOUND' AND s.state<>'BURNED'))) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_internal_cleanup_consistency AFTER INSERT OR UPDATE ON phase30_test_execution.internal_cleanup_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.check_internal_cleanup_consistency();
CREATE CONSTRAINT TRIGGER check_internal_cleanup_consistency AFTER INSERT OR UPDATE ON phase30_test_execution.slots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.check_internal_cleanup_consistency();
`;

/** Inert opt-in variant only. Historical DDL above stays immutable for reproduction.
 * No installer or startup selects this export; existing TEST schema is unchanged. */
export const VPS_TEST_COMPATIBLE_RUN_LEDGER_DDL = RUN_LEDGER_DDL
 .replace("CHECK(service_id='srv-dahnerh594qs73fp3420')",()=>"CHECK(service_id IN ('srv-dahnerh594qs73fp3420','cdnn-phase30-test'))");
