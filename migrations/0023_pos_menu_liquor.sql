-- Dine-in menu and drinks, POS only (owner, 2026-12; data/pos-menu.json). Additive only.
-- Alcohol has no PST: GST 5% + Liquor Consumption Tax (LCT) 10%. Both are part of tax_cents; kept apart for the LCT return.
ALTER TABLE orders ADD COLUMN liquor_gst_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN lct_cents INTEGER NOT NULL DEFAULT 0;

-- Coffee (225): cream and sugar, tick either or both.
INSERT OR IGNORE INTO option_groups (id, name, min_choices, max_choices, options_json, item_ids_json, sort, updated_by, updated_at)
VALUES ('coffee', 'Cream and sugar', 0, 2, '[{"name":"Cream","price_cents":0},{"name":"Sugar","price_cents":0}]', '[225]', 20, 'owner 2026-12', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
-- Sliced Beef in Chili Oil (205) has the chilli icon: it offers the spice level, like 0014.
UPDATE option_groups SET item_ids_json = json_insert(item_ids_json, '$[#]', 205)
  WHERE id = 'spice' AND NOT EXISTS (SELECT 1 FROM json_each(option_groups.item_ids_json) WHERE value = 205);
