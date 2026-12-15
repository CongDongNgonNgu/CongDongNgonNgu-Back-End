-- Additive Group send identity only. Never apply to Production without review.
-- Constant default needs no UPDATE backfill; ALTER/CHECK still take migration locks.
CREATE FUNCTION phase30_group_original_attachment_ids_valid(ids uuid[])
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog AS $body$
 SELECT COALESCE(
   ids IS NOT NULL
   AND pg_catalog.cardinality(ids) <= 4
   AND COALESCE(pg_catalog.array_ndims(ids),1) = 1
   AND COALESCE(pg_catalog.array_lower(ids,1),1) = 1
   AND pg_catalog.cardinality(ids) = (SELECT pg_catalog.count(DISTINCT id) FROM pg_catalog.unnest(ids) AS entries(id)),
   false
 )
$body$;
ALTER TABLE study_group_texts ADD COLUMN original_attachment_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
ALTER TABLE study_group_texts ADD CONSTRAINT phase30_group_original_attachment_ids_valid
 CHECK (phase30_group_original_attachment_ids_valid(original_attachment_ids));
CREATE FUNCTION phase30_group_original_attachment_ids_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
BEGIN
 IF NEW.original_attachment_ids IS DISTINCT FROM OLD.original_attachment_ids THEN
   RAISE EXCEPTION 'Group send attachment identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END
$body$;
CREATE TRIGGER phase30_group_original_attachment_ids_immutable
 BEFORE UPDATE OF original_attachment_ids ON study_group_texts
 FOR EACH ROW EXECUTE FUNCTION phase30_group_original_attachment_ids_immutable();
