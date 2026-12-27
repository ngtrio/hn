-- 1. Track full-comment availability on items without bloating feed list queries
ALTER TABLE items ADD COLUMN full_comments_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN full_comments_updated_at TEXT;

-- 2. Chunked storage for full translated comment trees (keeps each SQL statement well under D1 size limits)
CREATE TABLE IF NOT EXISTS item_full_comment_chunks (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  chunk_idx INTEGER NOT NULL,
  chunk_text TEXT NOT NULL,
  PRIMARY KEY (item_id, chunk_idx)
);

-- 3. Runtime collector strategy settings editable from /admin
CREATE TABLE IF NOT EXISTS collector_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. Manual trigger jobs for single-item full comments and on-demand syncs
CREATE TABLE IF NOT EXISTS manual_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_type TEXT NOT NULL DEFAULT 'full_comments',
  external_id TEXT,
  item_id TEXT,
  full_comments INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued',
  progress_done INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_manual_jobs_created ON manual_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_manual_jobs_item_status ON manual_jobs(item_id, status);
