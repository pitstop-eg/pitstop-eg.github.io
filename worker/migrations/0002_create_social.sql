-- Normalized Social Posts, curated TikTok sources, and per-platform sync state.
-- Editorial flags (is_hidden, is_pinned, sort_order) live on social_posts and
-- must survive re-syncs (upsert on platform + external_id in later tickets).
CREATE TABLE social_posts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram', 'tiktok')),
  external_id TEXT NOT NULL,
  permalink TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL DEFAULT 'image',
  caption TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  thumbnail_key TEXT,
  has_media INTEGER NOT NULL DEFAULT 0,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER,
  source TEXT NOT NULL DEFAULT '',
  raw_updated_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (platform, external_id)
);

CREATE INDEX idx_social_posts_public
  ON social_posts (platform, is_hidden, is_pinned DESC, sort_order ASC, published_at DESC);

CREATE TABLE tiktok_sources (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  published_at TEXT,
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE social_sync_state (
  platform TEXT PRIMARY KEY CHECK (platform IN ('facebook', 'instagram', 'tiktok')),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  last_alert_at TEXT
);
