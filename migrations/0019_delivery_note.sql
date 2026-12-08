-- A note for the driver ("side door, call on arrival"), separate from customer_notes, which is about the food.
-- Printed under the address on both slips. Additive only.
ALTER TABLE orders ADD COLUMN delivery_note TEXT;
