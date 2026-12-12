// POST /api/orders/:id/feedback?t=<public_token>  {rating, comment}  (the customer, from the confirmation page)
// GET  /api/admin/feedback                                            (managers on /jadmin/)
import { json, readJson } from '../lib/http.js';
import { listFeedback, saveFeedback } from '../services/feedback.js';

export async function postFeedback(request, env, { id }) {
  const token = new URL(request.url).searchParams.get('t');
  await saveFeedback(env.DB, id, token, await readJson(request));
  return json({ success: true });
}
export async function getFeedback(request, env) {
  return json({ success: true, ...(await listFeedback(env.DB)) });
}
