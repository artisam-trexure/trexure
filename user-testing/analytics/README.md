# Analytics export: 17 to 31 December 2026

[`posthog-events-2026-12-17_2026-12-31.csv`](posthog-events-2026-12-17_2026-12-31.csv) has the 23 events that the live testnet app
sent to PostHog in these two weeks, exported on 31 December. The first one is from 23 December.

| Workspace | Events |
|---|---|
| Tester 1 | 8 |
| Tester 2 | 7 |
| A workspace that existed before the test | 5 |
| Two workspaces that only signed up | 2 |
| A new workspace with one payment | 1 |

| Event | Count |
|---|---|
| Created a payment | 6 |
| Added an employee | 5 |
| Created a workspace | 4 |
| Created a payroll draft | 3 |
| Created a shareable proof link | 3 |
| Claimed a payment (simulated bank payout) | 2 |

## How to read it

- **Left out:** 34 events from 21 December, when analytics was being built. They come from development and automated tests, not from
  testers. Tests no longer send events.
- **Removed from the file:** internal IDs, and the IP address PostHog recorded with each event. For these 23 events it was always an
  address of our hosting provider, because the app's server sends the events. No user's IP address was in the export.
- **From 30 December, only people who accept analytics are counted**, and sign-ups and claims are no longer recorded. Later numbers
  cannot be compared directly with these.
- The numbers are small. They show which steps were used, not how many people use Trexure.
