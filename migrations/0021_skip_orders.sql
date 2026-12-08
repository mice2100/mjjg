-- SkipTheDishes orders that staff type into the POS by hand until Skip approves an integration (owner, 2026-12).
-- skip_no is Skip's order number; NULL = not a Skip order. `source` stays Walk-in (it has a CHECK list). Additive only.
ALTER TABLE orders ADD COLUMN skip_no TEXT;
