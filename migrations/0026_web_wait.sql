-- The website's wait (minutes) when a website order without a chosen time was placed (owner, 2026-12-11):
-- managers change it on /jadmin/ when the kitchen is busy, so each order keeps the wait it was promised. Additive only.
ALTER TABLE orders ADD COLUMN web_wait_min INTEGER;
