/** Inert fixed TEST tooling DDL only. Separate compatible installation must review
 * ownership/drift and preserve existing history. Never execute during import or boot.
 * Shared-role operator trust is procedural; table owners can still change DDL. */
export const STARTUP_EXPECTATION_DDL = `
CREATE TABLE phase30_test_execution.startup_expectations (
 schema integer NOT NULL CHECK(schema=1),
 waiting_nonce uuid PRIMARY KEY CHECK(waiting_nonce::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 run_id uuid NOT NULL CHECK(run_id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 activation_id uuid NOT NULL CHECK(activation_id::text ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),
 source_sha text NOT NULL CHECK(source_sha ~ '^[a-f0-9]{40}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 service text NOT NULL CHECK(service='srv-dahnerh594qs73fp3420'),
 branch text NOT NULL CHECK(branch='dev'),
 not_before timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 expected_deployment_id text NOT NULL CHECK(expected_deployment_id ~ '^dep-[a-z0-9-]{1,80}$'),
 processor_resources_sha256 text NOT NULL CHECK(processor_resources_sha256 ~ '^[a-f0-9]{64}$'),
 observed_at timestamptz NOT NULL,
 CHECK(isfinite(not_before) AND isfinite(expires_at) AND isfinite(observed_at)),
 CHECK(not_before=date_trunc('milliseconds',not_before) AND expires_at=date_trunc('milliseconds',expires_at) AND observed_at=date_trunc('milliseconds',observed_at)),
 CHECK(expires_at>not_before AND expires_at<=not_before+interval '10 minutes'),
 CHECK(observed_at>=not_before AND observed_at<expires_at)
);
CREATE FUNCTION phase30_test_execution.reject_startup_expectation_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'TEST_STARTUP_EXPECTATION_IMMUTABLE';
END;
$$;
CREATE TRIGGER startup_expectation_immutable BEFORE UPDATE OR DELETE ON phase30_test_execution.startup_expectations
 FOR EACH ROW EXECUTE FUNCTION phase30_test_execution.reject_startup_expectation_mutation();
CREATE TRIGGER startup_expectation_no_truncate BEFORE TRUNCATE ON phase30_test_execution.startup_expectations
 FOR EACH STATEMENT EXECUTE FUNCTION phase30_test_execution.reject_startup_expectation_mutation();
`;

/** Inert opt-in variant only. Historical DDL above stays immutable for reproduction.
 * No installer or startup selects this export; existing TEST schema is unchanged. */
export const VPS_TEST_COMPATIBLE_STARTUP_EXPECTATION_DDL = STARTUP_EXPECTATION_DDL
 .replace("CHECK(service='srv-dahnerh594qs73fp3420')",()=>"CHECK(service IN ('srv-dahnerh594qs73fp3420','cdnn-phase30-test'))")
 .replace("CHECK(expected_deployment_id ~ '^dep-[a-z0-9-]{1,80}$')",()=>"CHECK((service='srv-dahnerh594qs73fp3420' AND expected_deployment_id ~ '^dep-[a-z0-9-]{1,80}$') OR (service='cdnn-phase30-test' AND expected_deployment_id ~ '^vps-[a-f0-9]{32}$'))");
