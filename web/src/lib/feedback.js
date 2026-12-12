// Feedback after a website order (owner, 2026-12-11: tap choices, simple for customers).
// Shared by the order page (src/scripts/order.js) and the Worker (worker/services/feedback.js).
// Answers are stored as these English texts, so /jadmin/ shows them as they are.

/** How was ordering online? One tap; stored as rating 1-5. */
export const FEEDBACK_RATINGS = [
  { rating: 5, label: 'Great', icon: '😀' },
  { rating: 3, label: 'OK', icon: '🙂' },
  { rating: 1, label: 'Not good', icon: '🙁' },
];

/** What could we do better? Any number of taps. */
export const FEEDBACK_CHOICES = [
  'All good',
  'Finding dishes',
  'Wait time',
  'Prices',
  'Delivery fee',
  'Paying online',
  'Website was slow',
];
