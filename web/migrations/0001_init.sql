-- 1. 主内容表（HN 专精，同时通过 source + external_id 与扩展 JSON 字段预留多源能力）
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'hn',
  external_id TEXT NOT NULL,
  hn_type TEXT NOT NULL DEFAULT 'story',

  -- 原始元数据
  url TEXT,
  discussion_url TEXT NOT NULL,
  domain TEXT,
  author TEXT,
  title_original TEXT NOT NULL,
  original_language TEXT NOT NULL DEFAULT 'en',

  -- 中文 AI 产出内容（8 字段精简契约）
  title_zh TEXT NOT NULL,
  tldr_zh TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  tags_json TEXT NOT NULL DEFAULT '[]',
  article_points_json TEXT NOT NULL DEFAULT '[]',
  comment_consensus_zh TEXT,
  comment_perspectives_json TEXT NOT NULL DEFAULT '[]',
  featured_threads_json TEXT NOT NULL DEFAULT '[]',
  translations_json TEXT,

  -- 抽取状态与诚实降级标记
  extraction_status TEXT NOT NULL,
  extraction_reason TEXT,

  -- 热度与评论刷新追踪
  score INTEGER NOT NULL DEFAULT 0,
  num_comments INTEGER NOT NULL DEFAULT 0,
  last_summarized_comments INTEGER NOT NULL DEFAULT 0,
  comment_refresh_count INTEGER NOT NULL DEFAULT 0,
  last_comment_refreshed_at TEXT,

  -- 模型与成本可观测字段
  model_name TEXT,
  prompt_version TEXT,
  extra_json TEXT,

  -- 时间维度（UTC ISO-8601 + 东八区归档日期）
  published_at TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  ingested_date TEXT NOT NULL,
  metrics_updated_at TEXT NOT NULL,

  UNIQUE(source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_items_ingested_at ON items(ingested_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_ingested_date_score ON items(ingested_date DESC, score DESC);
CREATE INDEX IF NOT EXISTS idx_items_category_ingested ON items(category, ingested_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_hn_type_ingested ON items(hn_type, ingested_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_source_ingested ON items(source, ingested_at DESC);

-- 2. 规范化标签关联表
CREATE TABLE IF NOT EXISTS item_tags (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  tag_norm TEXT NOT NULL,
  PRIMARY KEY (item_id, tag_norm)
);

CREATE INDEX IF NOT EXISTS idx_item_tags_norm ON item_tags(tag_norm, item_id);

-- 3. 全文检索表（FTS5 trigram 支持中英文连续子串检索）
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  item_id UNINDEXED,
  title_original,
  title_zh,
  tldr_zh,
  article_points_text,
  comment_text,
  tags_text,
  domain,
  tokenize = 'trigram'
);

-- 4. 同步流水线运行监控表（支撑 /stats 页面与 24h 成本熔断）
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  discovered_count INTEGER NOT NULL DEFAULT 0,
  new_summarized INTEGER NOT NULL DEFAULT 0,
  comments_refreshed INTEGER NOT NULL DEFAULT 0,
  metrics_updated INTEGER NOT NULL DEFAULT 0,
  extraction_ok INTEGER NOT NULL DEFAULT 0,
  extraction_restricted INTEGER NOT NULL DEFAULT 0,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
  model_name TEXT,
  error_summary TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_started ON sync_runs(started_at DESC);
