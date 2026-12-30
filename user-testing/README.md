# User testing

Trexure is tested every week of the Instawards sprint by people who have not used it before. This folder has the guide they
follow, what they answered, and what changed because of it. Everything runs on the Stellar **testnet**, with made-up names and
no real money.

| Week | Test window | Testers | Status | Files |
|---|---|---|---|---|
| 1 | 23 – 26 Dec 2026 | 2 | Done | [Guide](week-1/testing-guide.docx) · [Answers](week-1/results.md) · [What we changed](week-1/feedback-and-actions.md) · [Events](week-1/events.csv) |
| 2 | until 2 Jan 2027, 12:00 noon (Philippine time) | Open | Running | [Guide](week-2/testing-guide.docx) · [Status and focus](week-2/README.md) |

The app's own event data for these weeks is in [`analytics/`](analytics/README.md).

## How a test works

- One session of about 65 to 70 minutes, alone, in the tester's own new workspace on https://app.trexure.xyz.
- 13 parts: sign up, create a payment, check its proof, settle it, read the receipt, reports, employees, payroll draft, activity
  log, a proof link opened as an outsider, a private payout, and claiming it.
- Some steps are meant to fail (a short password, an amount of 0, a changed proof link, a second claim), to check the messages.
- After each part the tester ticks a checklist, adds a screenshot and answers short questions. Ratings go from 1 (very hard) to
  5 (very easy).

## Privacy

Testers appear as "Tester 1" and "Tester 2". Their names, email addresses, workspace names, screen recordings and screenshots are
kept by the team and are not in this folder, because this repository is public.
