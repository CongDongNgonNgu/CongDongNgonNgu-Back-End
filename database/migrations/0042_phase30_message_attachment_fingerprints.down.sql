-- Disposable isolated development schema only. Never roll back shared TEST/Production.
DROP TRIGGER phase30_message_original_attachment_ids_immutable ON direct_messages;
ALTER TABLE direct_messages DROP CONSTRAINT phase30_message_original_attachment_ids_valid;
ALTER TABLE direct_messages DROP COLUMN original_attachment_ids;
DROP FUNCTION phase30_message_original_attachment_ids_immutable();
DROP FUNCTION phase30_message_original_attachment_ids_valid(uuid[]);
