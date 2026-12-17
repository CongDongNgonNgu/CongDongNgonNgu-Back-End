/** Exact reviewed schema138 reverse delta; fail closed on later DDL drift. */
export const VIDEO_SCHEMA_REFERENCE = {
  legacyCommit: "5330be52ccd44377488899c2c0a3f229239729bc",
  activationDdlSha256:
    "f0388837b79f051ecb0e9a307718fef56f0fcf555ecf935bf72b015ff57a11b0",
  patches: [
    {
      current:
        " finalization_format text CHECK(finalization_format IN ('IMAGE','VIDEO')),\n",
      legacy:
        " finalization_format text CHECK(finalization_format IN ('IMAGE')),\n",
    },
    {
      current:
        "  ((finalization_mode='PRODUCER' AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END) OR\n",
      legacy:
        "  ((finalization_mode='PRODUCER' AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format='IMAGE' THEN 8 ELSE 5 END) OR\n",
    },
    {
      current:
        "       (kind='NORMALIZED' AND format IS NOT NULL AND format IN ('TEXT','IMAGE','VIDEO') AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL) OR\n       (kind='THUMBNAIL' AND format IS NOT NULL AND format IN ('IMAGE','VIDEO') AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL)),\n",
      legacy:
        "       (kind='NORMALIZED' AND format IS NOT NULL AND format IN ('TEXT','IMAGE') AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL) OR\n       (kind='THUMBNAIL' AND format IS NOT NULL AND format='IMAGE' AND retirement_operation_key IS NULL AND sha256 IS NULL AND byte_count IS NULL)),\n",
    },
    {
      current:
        "        ((kind='SOURCE' AND manifest_sha256=sha256 AND manifest_byte_count=byte_count) OR (kind IN ('NORMALIZED','THUMBNAIL') AND manifest_byte_count BETWEEN 1 AND CASE WHEN kind='THUMBNAIL' THEN 262144 WHEN format='IMAGE' THEN 4194304 WHEN format='VIDEO' THEN 3145728 ELSE 65536 END))))\n",
      legacy:
        "        ((kind='SOURCE' AND manifest_sha256=sha256 AND manifest_byte_count=byte_count) OR (kind IN ('NORMALIZED','THUMBNAIL') AND manifest_byte_count BETWEEN 1 AND CASE WHEN kind='THUMBNAIL' THEN 262144 WHEN format='IMAGE' THEN 4194304 ELSE 65536 END))))\n",
    },
    {
      current:
        "    OR (SELECT count(*) FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND finalization_format='VIDEO' AND finalization_mode='PRODUCER')>1\n    -- Every tagged IMAGE/VIDEO producer is executable only with all three exact prelisted jobs.\n    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format IN ('IMAGE','VIDEO') AND o.finalization_mode='PRODUCER' AND\n",
      legacy:
        "    -- Every tagged IMAGE producer is executable only with all three exact prelisted jobs.\n    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format='IMAGE' AND o.finalization_mode='PRODUCER' AND\n",
    },
    {
      current:
        "       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='NORMALIZED' AND i.format=o.finalization_format AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1\n       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='THUMBNAIL' AND i.format=o.finalization_format AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1))\n",
      legacy:
        "       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='NORMALIZED' AND i.format='IMAGE' AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1\n       OR (SELECT count(*) FROM phase30_test_execution.internal_cleanup_entries i WHERE i.run_id=o.run_id AND i.kind='THUMBNAIL' AND i.format='IMAGE' AND i.creator_operation_key=o.operation_key AND i.attachment_id=o.attachment_id)<>1))\n",
    },
    {
      current:
        "      WHERE n.run_id=NEW.run_id AND n.kind='NORMALIZED' AND n.format IN ('IMAGE','VIDEO') AND\n       (t.format<>n.format OR t.attachment_id<>n.attachment_id OR t.attempt_id<>n.attempt_id OR t.claim_id=n.claim_id OR t.supervision_id=n.supervision_id))\n",
      legacy:
        "      WHERE n.run_id=NEW.run_id AND n.kind='NORMALIZED' AND n.format='IMAGE' AND\n       (t.format<>'IMAGE' OR t.attachment_id<>n.attachment_id OR t.attempt_id<>n.attempt_id OR t.claim_id=n.claim_id OR t.supervision_id=n.supervision_id))\n",
    },
    {
      current:
        "    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format IN ('IMAGE','VIDEO') AND o.finalization_mode='PRODUCER' AND\n",
      legacy:
        "    OR EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations o WHERE o.run_id=NEW.run_id AND o.finalization_format='IMAGE' AND o.finalization_mode='PRODUCER' AND\n",
    },
    {
      current:
        " IF NOT FOUND OR creator.attachment_id<>NEW.attachment_id OR creator.processing_attempts<>(CASE WHEN NEW.kind='SOURCE' THEN 0 ELSE 1 END) OR creator.slot_count<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END)\n  OR (NEW.kind<>'SOURCE' AND creator.finalization_format IS DISTINCT FROM (CASE WHEN NEW.format IN ('IMAGE','VIDEO') THEN NEW.format ELSE NULL::text END))\n",
      legacy:
        " IF NOT FOUND OR creator.attachment_id<>NEW.attachment_id OR creator.processing_attempts<>(CASE WHEN NEW.kind='SOURCE' THEN 0 ELSE 1 END) OR creator.slot_count<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format='IMAGE' THEN 8 ELSE 5 END)\n  OR (NEW.kind<>'SOURCE' AND creator.finalization_format IS DISTINCT FROM (CASE WHEN NEW.format='IMAGE' THEN 'IMAGE'::text ELSE NULL::text END))\n",
    },
    {
      current:
        "  OR (SELECT count(DISTINCT s.role) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=NEW.run_id AND m.operation_key=NEW.creator_operation_key)<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format IN ('IMAGE','VIDEO') THEN 6 ELSE 5 END)\n",
      legacy:
        "  OR (SELECT count(DISTINCT s.role) FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=NEW.run_id AND m.operation_key=NEW.creator_operation_key)<>(CASE WHEN NEW.kind<>'SOURCE' AND NEW.format='IMAGE' THEN 6 ELSE 5 END)\n",
    },
    {
      current:
        " IF NEW.retirement_operation_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND operation_key=NEW.retirement_operation_key AND attachment_id=NEW.attachment_id AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format IN ('IMAGE','VIDEO') THEN 8 ELSE 5 END AND (finalization_format IS DISTINCT FROM 'VIDEO' OR NEW.byte_count<=3145728)) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;\n",
      legacy:
        " IF NEW.retirement_operation_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM phase30_test_execution.bound_operations WHERE run_id=NEW.run_id AND operation_key=NEW.retirement_operation_key AND attachment_id=NEW.attachment_id AND processing_attempts=1 AND slot_count=CASE WHEN finalization_format='IMAGE' THEN 8 ELSE 5 END) THEN RAISE EXCEPTION 'TEST_ADMISSION_LEDGER';END IF;\n",
    },
  ],
  currentDdlSha256:
    "80ef8b452cb90bcd40fb5a94f45c3f90c1704d9b228fe5ab1debfad350d7883f",
  legacyDdlSha256:
    "ba82eda14f5bd6a062c66ab198eee8b9824884330df70cf47495d0320428f040",
} as const;
