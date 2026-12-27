-- Partial index for fast deep-read (full comments) filtering and tracking queries
CREATE INDEX IF NOT EXISTS idx_items_full_comments_updated
  ON items(full_comments_updated_at DESC, published_at DESC, id DESC)
  WHERE full_comments_count > 0;
