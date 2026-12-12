// Feedback after a website order about using the website, not the food (owner, 2026-12-11: tap choices, simple for customers).
// Shared by the order page (src/scripts/order.js) and the Worker (worker/services/feedback.js).
// Answers are stored as these English texts, so /jadmin/ shows them as they are.

/** How easy was our website to use? One tap; stored as rating 5 / 3 / 1. */
export const FEEDBACK_RATINGS = [
  { rating: 5, label: 'Easy', icon: '😀' },
  { rating: 3, label: 'OK', icon: '🙂' },
  { rating: 1, label: 'Hard', icon: '🙁' },
];

/** What could be easier on the website? Any number of taps. */
export const FEEDBACK_CHOICES = [
  'All good',
  'Finding dishes',
  'Choosing options',
  'Entering my address',
  'Too many steps',
  'Paying online',
  'Slow to load',
  'Hard on my phone',
];
