-- Customer feedback after a website order (owner, 2026-12-11): stars 1-5 and an optional comment,
-- one per order, sent from the confirmation page. Read on /jadmin/ → Customer Feedback.
CREATE TABLE feedback (
  order_id TEXT PRIMARY KEY,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_feedback_created ON feedback (created_at);
