-- Cutlery and chopsticks a Skip customer asks for (owner, 2026-12): counts, printed below the drinks. Additive only.
ALTER TABLE orders ADD COLUMN cutlery INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN chopsticks INTEGER NOT NULL DEFAULT 0;
