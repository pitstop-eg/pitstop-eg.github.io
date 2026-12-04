-- Project briefs. One row per accepted submission.
CREATE TABLE briefs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  brand TEXT NOT NULL,
  budget TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  lanes TEXT NOT NULL,
  message TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '/ar',
  created_at TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_briefs_created_at ON briefs (created_at DESC);
