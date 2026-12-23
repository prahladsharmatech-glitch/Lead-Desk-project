-- Backfill notes.content from notes.body for rows missed by 003_notes_content.sql
-- (which checked `WHERE content IS NOT NULL` instead of `IS NULL`).
-- Preserves any existing valid, non-empty content.
UPDATE notes
SET content = body
WHERE (content IS NULL OR TRIM(content) = '')
  AND body IS NOT NULL;
