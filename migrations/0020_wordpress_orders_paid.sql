-- The old WordPress site takes payment online: an order that came through is paid (owner, 2026-12).
-- New imports get this from worker/services/woocommerce.js. Orders with an in-store payment stay as they are.
UPDATE orders SET payment_status = 'paid'
WHERE source = 'WooCommerce' AND payment_status = 'in_store' AND status != 'cancelled'
  AND id NOT IN (SELECT order_id FROM order_payments);
