-- Enforce uniqueness for non-NULL submission_id values so duplicate or concurrent
-- retries cannot create multiple leads for the same enquiry submission.
-- NULL values remain allowed for backward compatibility with clients that do not send submission_id.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
ON leads (submission_id)
WHERE submission_id IS NOT NULL;
