# Week 1: what testers answered

Two testers, 23 and 24 December 2026, on the live testnet app. Both finished all 13 parts and reported that nothing failed
unexpectedly. Answers are shortened; the meaning is unchanged.

**This is a small sample.** Read it as a list of things to look into, not as a measurement.

| | Tester 1 | Tester 2 |
|---|---|---|
| Computer and browser | Windows 11, Edge | MacBook Air, Dia |
| Overall ease (1–5) | 4 | 2 |
| Would trust it with company payments | Not yet | Not yet |
| Error messages were clear | Yes | Yes |
| Understood what is private and what can be proven | Yes | Yes |

## Ratings (1–5)

| Part | Question | Tester 1 | Tester 2 |
|---|---|---|---|
| 1 | Creating a workspace | 4 | 1 |
| 4 | Trust in the proof result | 4 | 2 |
| 6 | Reading the receipt | 5 | 1 |
| 8 | Adding an employee | 5 | 2 |
| 11 | Proof page convinces me the payment happened | 5 | 2 |
| 13 | Getting paid | 5 | 2 |

## Answers by part

| Part | Question | Tester 1 | Tester 2 |
|---|---|---|---|
| 1 | Was it a problem that the form cleared after an error? | Yes, retyping the name and username every time | No |
| 2 | Could you tell what Trexure is for after a minute? | Yes | No |
| 2 | Unclear menu items | None, but "Advanced" could hint at what is inside | None |
| 3 | Fields clear? Time to submit? | Yes; about 10 seconds | Yes; 5 seconds or less |
| 4 | What did the proof show? | That the record is genuine, without exposing the details | Did not understand what it proves |
| 5 | Why were the details locked first? | Understood: the view key is needed to decrypt | Did not understand |
| 5 | Time to settle | About 5 seconds | 5 seconds or less |
| 6 | Would an accountant accept the receipt? | Mostly; missing legal names, tax breakdown and an official number | Does not know |
| 7 | Did the report match? What is missing? | Yes; recipient labels, fee totals per period, exchange rate per row | Yes; nothing |
| 8 | Unclear field | None; could say that the role is optional | The amount box was too narrow |
| 9 | Did the two-person rule make sense? | Yes, it prevents unauthorized or accidental runs | No |
| 9 | Would you trust the payroll figures? | Mostly; wants to see how deductions are worked out | No, doubts the figures |
| 10 | Were the activity lines clear? | Yes, but names like `zk.verify_proof` are too technical | No |
| 10 | What is missing from activity? | Device details and a link to the related record | Does not know |
| 11 | More or less than expected on the proof page? | About right; the independent stellar.expert link helped | Could not understand it |
| 12 | Was it clear that the note is like cash? | Yes | Yes |
| 13 | Did you feel safe claiming? | Yes, for a test; wants a preview of the PHP amount or two-factor login | No; a better interface would help |

## Final questions

| Question | Tester 1 | Tester 2 |
|---|---|---|
| Most useful | The proof link that anyone can check without an account | The Stellar integration |
| Most confusing | Batch payments under Advanced; which export button to use | The interface in general |
| Needed before company use | Security audit, password reset, live rates, clearer tax and compliance documentation | Does not know yet |
| Who would use it | Finance managers, founders, freelancers paid from abroad | Nobody so far |
| First thing to improve | Payroll deduction breakdown; keep form inputs after an error | The interface |

## Recorded events

While they tested, the app recorded 15 completed steps: 8 for Tester 1 and 7 for Tester 2 ([`events.csv`](events.csv)). The testing
guide told them about this beforehand. Since 30 December the app records steps only after a person accepts, so later weeks
will have fewer events.

| | Tester 1 | Tester 2 |
|---|---|---|
| First to last event | 1 h 0 min | 49 min |
| Payments created | 1 | 1 |
| Employees added | 2 | 2 |
| Payroll drafts | 1 | 1 |
| Proof links created | 2 | 1 |
| Payouts claimed (simulated bank payout) | 1 | 1 |
