-- 1. Drop redundant ingested_date column (derived from ingested_at; its index was dropped in 0007)
ALTER TABLE items DROP COLUMN ingested_date;

-- 2. Single-row precomputed snapshot cache for /stats (1 row_read per visit)
CREATE TABLE IF NOT EXISTS stats_cache (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 3. Targeted low-write-overhead indexes for sparse filters and admin job polling
CREATE INDEX IF NOT EXISTS idx_items_cat_ingested
  ON items(category, ingested_at DESC, published_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_items_non_story_ingested
  ON items(hn_type, ingested_at DESC, published_at DESC, id DESC)
  WHERE hn_type != 'story';

CREATE INDEX IF NOT EXISTS idx_items_deep_score
  ON items(score DESC, published_at DESC, id DESC)
  WHERE full_comments_count > 0;

CREATE INDEX IF NOT EXISTS idx_items_deep_comments
  ON items(num_comments DESC, published_at DESC, id DESC)
  WHERE full_comments_count > 0;

CREATE INDEX IF NOT EXISTS idx_manual_jobs_active
  ON manual_jobs(created_at DESC, job_type)
  WHERE status IN ('queued', 'running');
