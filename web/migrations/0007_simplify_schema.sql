-- Drop unused / excessive Cartesian composite indexes (keep global sort + partial deep-read indexes)
DROP INDEX IF EXISTS idx_items_ingested_date_score;
DROP INDEX IF EXISTS idx_items_cat_ingested;
DROP INDEX IF EXISTS idx_items_cat_score;
DROP INDEX IF EXISTS idx_items_cat_comments;
DROP INDEX IF EXISTS idx_items_type_ingested;
DROP INDEX IF EXISTS idx_items_type_score;
DROP INDEX IF EXISTS idx_items_type_comments;

-- Drop unused legacy columns on items and per-batch progress columns on manual_jobs
ALTER TABLE items DROP COLUMN original_language;
ALTER TABLE items DROP COLUMN comment_refresh_count;
ALTER TABLE items DROP COLUMN prompt_version;
ALTER TABLE manual_jobs DROP COLUMN full_comments;
ALTER TABLE manual_jobs DROP COLUMN progress_done;
ALTER TABLE manual_jobs DROP COLUMN progress_total;
