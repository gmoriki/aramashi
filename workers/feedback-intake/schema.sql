CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('error', 'request', 'ux')),
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  meeting_id TEXT,
  theme_slug TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'triaged', 'adopted', 'declined', 'spam')),
  public_issue_number INTEGER,
  notification_status TEXT NOT NULL CHECK (notification_status IN ('disabled', 'pending', 'sent', 'failed')),
  dedup_hash TEXT UNIQUE,
  -- すべて受付日時から起算。管理画面で status だけ変更しても期限が同期する。
  expires_at TEXT GENERATED ALWAYS AS (
    strftime('%Y-%m-%dT%H:%M:%fZ', created_at, CASE status
      WHEN 'spam' THEN '+7 days'
      WHEN 'adopted' THEN '+30 days'
      WHEN 'declined' THEN '+30 days'
      ELSE '+90 days'
    END)
  ) STORED NOT NULL,
  CHECK (meeting_id IS NULL OR theme_slug IS NULL)
);
CREATE INDEX IF NOT EXISTS feedback_expiry ON feedback(expires_at);
