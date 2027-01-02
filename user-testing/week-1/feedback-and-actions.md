# Week 1: what we changed

"Seen in review" means that testers did not report it; the team saw it in their screenshots or in the code.
Status as of 31 December 2026.

## Fixed

| What was wrong | From | Now |
|---|---|---|
| Sign-up cleared every field after an error | Tester 1 | Workspace name and username stay |
| Export PDF on the payment page did nothing | Tester 1 | Removed. Proof of payment (PDF) appears as soon as the payment settles |
| The amount box was too narrow when adding an employee | Tester 2 | Wider |
| The app said the public ledger hides the amount | Seen in review | It says that the amount is public and that the company and recipient are hidden |
| Long hashes overlapped in the PDF | Seen in review | Rows grow with their text |
| Dashboard times had no time zone | Seen in review | Shown in the reader's own time |
| A bank claim said "Paid" and "settling" together | Seen in review | One status, with a note that the payout is simulated |
| The New batch page highlighted the wrong menu item | Seen in review | Highlights Batch payments |
| An arrow covered the filter text in Activity | Seen in review | Fixed |
| The receipt listed a PHP 50.00 fee that was not in the total | Seen in review | "Not charged (demo)" |

## Open

| Suggestion | From | Plan |
|---|---|---|
| Show how payroll deductions are worked out | Both | Show SSS, PhilHealth, Pag-IBIG and tax per employee |
| Plainer names in Activity | Both | Replace names such as `zk.verify_proof` |
| Open the related record from Activity | Tester 1 | Link each entry |
| Show the expected PHP amount before claiming | Tester 1 | After the claim form changes planned for Week 3 |
| Say what the proof proves, why details are locked and why payroll needs two people | Tester 2 | One plain sentence at each point |
| Batch payments is hard to find | Tester 1 | Hint at what is inside Advanced, or move it |

## Later, or outside this sprint

- Password reset and two-factor login
- Legal names, tax breakdown and an official number on receipts
- Fee totals per period in reports
- Live PHP exchange rates
- Device details in Activity, after a decision on privacy
- A third-party security audit
