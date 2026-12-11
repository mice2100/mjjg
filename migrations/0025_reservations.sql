-- Table reservations taken by staff on the POS (owner, 2026-12). Local Moose Jaw date and time.
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,            -- YYYY-MM-DD
  time_min INTEGER NOT NULL,     -- minutes after midnight, e.g. 1110 = 6:30 PM
  name TEXT NOT NULL,
  phone TEXT NOT NULL,           -- 10 digits
  party INTEGER NOT NULL,        -- number of people
  notes TEXT,                    -- special requests
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_reservations_date ON reservations (date, time_min);
