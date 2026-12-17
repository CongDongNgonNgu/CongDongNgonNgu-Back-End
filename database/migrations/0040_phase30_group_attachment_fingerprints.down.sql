-- Disposable isolated development schema only. Never roll back shared TEST/Production.
DROP TRIGGER phase30_group_original_attachment_ids_immutable ON study_group_texts;
ALTER TABLE study_group_texts DROP CONSTRAINT phase30_group_original_attachment_ids_valid;
ALTER TABLE study_group_texts DROP COLUMN original_attachment_ids;
DROP FUNCTION phase30_group_original_attachment_ids_immutable();
DROP FUNCTION phase30_group_original_attachment_ids_valid(uuid[]);
