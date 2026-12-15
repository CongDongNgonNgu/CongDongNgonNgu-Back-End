-- Atomic Community reorder must support four occupied positions without reviving
-- removed bindings or weakening the 0..3 position bounds. Production apply is separate.
ALTER TABLE attachment_bindings ADD COLUMN live_community_position smallint
 GENERATED ALWAYS AS (CASE WHEN community_post_id IS NOT NULL AND removed_at IS NULL THEN position END) STORED;
ALTER TABLE attachment_bindings ADD CONSTRAINT phase30_community_live_attachment_position
 UNIQUE (community_post_id,live_community_position) DEFERRABLE INITIALLY IMMEDIATE;
DROP INDEX attachment_post_position;
