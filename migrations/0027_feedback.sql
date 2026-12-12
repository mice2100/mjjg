-- Customer feedback after a website order (owner, 2026-12-11): one tap for how it went (rating 5 Great,
-- 3 OK, 1 Not good), tap choices for what could be better (`choices`, JSON array of the texts in
-- web/src/lib/feedback.js) and an optional comment. One per order. Read on /jadmin/ → Customer Feedback.
CREATE TABLE feedback (
  order_id TEXT PRIMARY KEY,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  choices TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_feedback_created ON feedback (created_at);
