# User testing

Trexure is tested every week of the Instawards sprint by people who have not used it before. This folder has the guide they
follow, what they answered, and what changed because of it. Everything runs on the Stellar **testnet**, with made-up names and
no real money.

| Week | Test window | Testers | Status | Files |
|---|---|---|---|---|
| 1 | 23 – 26 Dec 2026 | 2 | Done | [Guide](week-1/testing-guide.docx) · [Answers](week-1/results.md) · [What we changed](week-1/feedback-and-actions.md) · [Events](week-1/events.csv) |
| 2 | 1 – 2 Jan 2027 | 2, plus 1 short onboarding | Done | [Guide](week-2/testing-guide.docx) · [Answers](week-2/results.md) · [What we changed](week-2/feedback-and-actions.md) · [Events](week-2/events.csv) |

The app's own event data for these weeks is in [`analytics/`](analytics/README.md).

## How a test works

- One session of about 65 to 70 minutes, alone, in the tester's own new workspace on https://app.trexure.xyz.
- 13 parts: sign up, create a payment, check its proof, settle it, read the receipt, reports, employees, payroll draft, activity
  log, a proof link opened as an outsider, a private payout, and claiming it.
- Some steps are meant to fail (a short password, an amount of 0, a changed proof link, a second claim), to check the messages.
- After each part the tester ticks a checklist, adds a screenshot and answers short questions. Ratings go from 1 (very hard) to
  5 (very easy).

## Privacy

These pages use IDs instead of names: "Tester 1" and "Tester 2" in Week 1, and "User 1" to "User 3" in Week 2. Week 1 recordings and
screenshots are kept by the team. Week 2 recordings and files are linked from the [Week 2 answers](week-2/results.md), with the testers'
permission.
