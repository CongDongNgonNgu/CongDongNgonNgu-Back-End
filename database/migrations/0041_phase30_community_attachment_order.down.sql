-- Disposable isolated schema only; never run against shared TEST or Production.
CREATE UNIQUE INDEX attachment_post_position ON attachment_bindings(community_post_id,position)
 WHERE removed_at IS NULL AND community_post_id IS NOT NULL;
ALTER TABLE attachment_bindings DROP CONSTRAINT phase30_community_live_attachment_position;
ALTER TABLE attachment_bindings DROP COLUMN live_community_position;
