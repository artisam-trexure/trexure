# Week 2: what users answered

Users 1 and 2 completed all 13 parts of the [guide](testing-guide.docx) in the live testnet app on 1 January 2027; User 2 finished after
midnight. Both are students who had not used a crypto wallet before. User 3 completed a 15-minute onboarding. Answers are shortened; the
meaning is unchanged.

**This is a small sample.** Read it as a list of things to look into, not as a measurement.

| | User 1 | User 2 |
|---|---|---|
| Browser | Brave | Chrome |
| Overall ease (1–5) | 5 | 4 |
| Would trust it with company payments | Once it is out of alpha | Yes, with more authentication |
| Error messages were clear | Yes | Yes |
| Understood what is private and what can be proven | Yes | Yes |

## Ratings (1–5)

| Part | Question | User 1 | User 2 |
|---|---|---|---|
| 1 | Creating a workspace | 5 | 5 |
| 4 | Trust in the proof result | 5 | 4 |
| 6 | Reading the receipt | 5 | 5 |
| 8 | Adding an employee | 5 | 5 |
| 11 | Proof page convinces me the payment happened | 5 | 4 |
| 13 | Getting paid | 5 | 5 |

## Answers by part

| Part | Question | User 1 | User 2 |
|---|---|---|---|
| 2 | Could you tell what Trexure is for after a minute? | Yes | No |
| 2 | Unclear menu items | "Advanced", until it was opened | None |
| 2 | Was the analytics choice clear? | Yes | Yes, no sensitive information is shared |
| 3 | Time to submit | 10 to 15 seconds | Less than 30 seconds |
| 4 | What did the proof show? | That a valid 25 USDC payment exists, without showing who sent or received it | That the app can be checked with an independent source |
| 4 | Is a public amount private enough? | For most contractor payouts, but someone who knows the rate could guess who was paid | Yes |
| 5 | Why were the details locked first? | Understood | Understood |
| 6 | Would an accountant accept the receipt? | Not for tax filing yet: legal names, tax ID, official number and address are missing | Yes |
| 6 | What happened to the money? | Test XLM was exchanged for 25 USDC, then a PHP bank payout was simulated | It was exchanged into the other person's currency |
| 7 | What should the report include? | Recipient, memo, exchange rate and total fees per transaction | Nothing |
| 9 | Did the two-person rule make sense? | Yes | Yes |
| 9 | Would you trust the payroll figures? | Yes | Not at first; would check them again |
| 10 | What is missing from activity? | Plain descriptions, IP address and device | All the payment actions they did |
| 11 | More or less than expected on the proof page? | More | More |
| 12 | Was it clear that the note is like cash? | Yes | No |
| 13 | Did you feel safe claiming? | Yes; a PIN or an email lock would help | Yes |

## Final questions

| Question | User 1 | User 2 |
|---|---|---|
| Most useful | The proof link and the settlement receipt | Signing in as the person being paid |
| Most confusing | "Advanced" and "Privacy" | Triggering the payout |
| Needed before company use | Security audit, real bank payouts, password recovery, tax-ready receipts | More authentication |
| First thing to improve | Short explanations of terms such as "Enclave" and "View Key" | Nothing |
| Did anything not work? | No | On a new payroll run, the year of the period end and pay date did not change with the period start |

## User 3: 15-minute onboarding

They sent 10 test XLM from their own workspace, claimed it into their own Stellar wallet ([`73fe53cf…0496`](https://stellar.expert/explorer/testnet/tx/73fe53cf6f30c25b84a90355f4c79abaf9f6c8d76a66bf543faf900aea230496)) and downloaded the receipt, in
about 9 minutes.

- Ease of use: 3 out of 5. They did not get stuck, and connecting the wallet worked.
- They would not use it yet: it needs a more polished experience and a clearer explanation of how transactions are kept secure.

## Recordings

Unedited, shared with the testers' permission. They show the testers' own screens, including account names and email addresses.

| User | Recording |
| --- | --- |
| User 1 | 7 videos, 31 min in total: [1 workspace and payment](https://www.loom.com/share/980619847b3049c1a0b4327f6435fbbd) · [2 checking the proof](https://www.loom.com/share/15a9191bea2a47dfa4349dcb5356ff7e) · [3 receipt and reports](https://www.loom.com/share/2598bb05d63349d7aa503202b086754c) · [4 employees](https://www.loom.com/share/920e17466e664c5493b892e61f248ee2) · [5 payroll and activity](https://www.loom.com/share/222a3f435ab145babaf8051ec7ebb1c1) · [6 proof link and batch payment](https://www.loom.com/share/1b879fe536c046c1ab91167f76a5c124) · [7 claiming the payment](https://www.loom.com/share/6c1c569b81044abab6af976f63faaf23) |
| User 2 | [video, 41 min](https://www.loom.com/share/3999c302fc584e76b9abbcac9548cd40) |
| User 3 | None. The 15-minute onboarding does not include a recording |

The completed guides, screenshots, receipts and analytics are in the [Week 2 evidence folder](https://drive.google.com/drive/folders/1CS1AysiaDmku4-B6o4wv_oKtbURT1UP8).

## Recorded events

The app recorded 17 steps: 9 for User 1 and 8 for User 2 ([`events.csv`](events.csv)). It does not record sign-ups, claims, batch payments
or the proof of payment PDF, so User 3 has no events.

| | User 1 | User 2 |
|---|---|---|
| Payments created | 1 | 1 |
| Employees added | 2 | 2 |
| Payroll drafts | 5 | 1 |
| Proof links created | 1 | 4 |

Their payments settled in USDC: User 1 [`3ddbee70…d3cb`](https://stellar.expert/explorer/testnet/tx/3ddbee703c99bd91f5ac14d1d0cada56a3765534dfc6b2f1ac3153c2a88bd3cb), User 2 [`3eb8fc71…070b`](https://stellar.expert/explorer/testnet/tx/3eb8fc714835502d7bb06025385a65c7c5bea5810e3a7c419922d8c8a64e070b).
