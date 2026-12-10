-- Where a delivery goes, for its fee (owner, 2026-12): 'house' | 'apartment' (inside Moose Jaw) or
-- 'km10' | 'km15' | 'km30' (outside the city, by distance). NULL on older orders: placeOfFee() guesses from the fee.
ALTER TABLE orders ADD COLUMN delivery_place TEXT;
