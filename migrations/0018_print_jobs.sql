-- Direct printing: the receipt printer (Epson TM-T88VI, Server Direct Print) asks the Worker for work
-- every few seconds. One row per slip. The slip is drawn when the printer fetches it
-- (worker/services/receipt.js). Printer settings live in sync_state ('printer', 'printer_seen').
-- Additive only.

CREATE TABLE print_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK (kind IN ('customer', 'merchant', 'kitchen', 'test')),
  order_id    TEXT,
  ticket_id   INTEGER,                               -- kitchen: kitchen_tickets.id
  dedupe_key  TEXT UNIQUE,                           -- automatic slips print once; NULL for manual ones
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'done', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  error       TEXT,                                  -- the printer's last answer, e.g. EPTR_REC_EMPTY
  created_at  TEXT NOT NULL,
  next_at     TEXT NOT NULL,                         -- not before; while 'sent': give up waiting for the result then
  done_at     TEXT
);
CREATE INDEX idx_print_jobs_status ON print_jobs(status, next_at);
