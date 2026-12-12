-- Replace older single/2-column indexes and remove unused source index
DROP INDEX IF EXISTS idx_items_ingested_at;
DROP INDEX IF EXISTS idx_items_category_ingested;
DROP INDEX IF EXISTS idx_items_hn_type_ingested;
DROP INDEX IF EXISTS idx_items_source_ingested;

-- Global sort indexes (all with published_at DESC, id DESC for O(page_size) keyset pagination)
CREATE INDEX IF NOT EXISTS idx_items_ingested_pub ON items(ingested_at DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_score_pub ON items(score DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_comments_pub ON items(num_comments DESC, published_at DESC, id DESC);

-- Category x sort composite indexes
CREATE INDEX IF NOT EXISTS idx_items_cat_ingested ON items(category, ingested_at DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_cat_score ON items(category, score DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_cat_comments ON items(category, num_comments DESC, published_at DESC, id DESC);

-- HN channel (hn_type) x sort composite indexes
CREATE INDEX IF NOT EXISTS idx_items_type_ingested ON items(hn_type, ingested_at DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_type_score ON items(hn_type, score DESC, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_type_comments ON items(hn_type, num_comments DESC, published_at DESC, id DESC);
