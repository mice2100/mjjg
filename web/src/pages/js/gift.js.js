// Publishes src/lib/gift.js unbundled at /js/gift.js for the staff app, like slots.js (which it imports).
import source from '../../lib/gift.js?raw';

export const GET = () => new Response(source, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });
