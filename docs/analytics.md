# Product analytics (PostHog)

Added in #291 to see where alpha testers get stuck in the self-serve test, without weakening
Trexure's privacy promise.

## How it works

- **Events are server-side only.** They are sent from Trexure's server to PostHog's capture API
  (`lib/analytics/index.ts`), so nothing from the page (URLs, claim or activation tokens, form
  fields) can end up in an event. There is no autocapture. The one thing the browser can send is a
  masked recording, after the user accepts it: see [Session replay](#session-replay).
- **Off by default.** Nothing is sent unless `ENABLE_ANALYTICS=true` and `POSTHOG_KEY` is set.
  With the flag off, `track()` returns immediately: no network call, no database lookup.
- **Never in the way.** `track()` is fire-and-forget with a 3-second timeout; a PostHog outage
  logs a warning and never fails or slows the request it describes.

## Identity

Identify by user, group by tenant (#291):

- `distinct_id = user:<userId>` when a signed-in user (or an employee activating their portal) did
  the action; `tenant:<tenantId>` when no user did (API-key calls, recipient claims).
- Every event carries `$groups: { tenant: <tenantId> }`, so a funnel can be read per person or, with
  PostHog group analytics, per workspace.

Both ids are internal cuids. No user names or emails are sent. We can still match an id to a person, so
the events are personal information: `/privacy` describes them, and sign-up, invite, claim and portal
pages link to it. Keep `/privacy` in step with this file, PostHog's plan (retention) and `POSTHOG_HOST`
(where the data is stored).

**When someone objects** or asks for deletion: add their user id (or workspace id) to
`ANALYTICS_EXCLUDED_IDS`, comma-separated, on both `web` and `worker`, then delete the person
`user:<id>` and their events in PostHog. Recordings are not linked to an account, so they cannot be looked
up by person; they expire by themselves.

## What is never sent

Emails, names, wallet or Stellar addresses, amounts, currencies, claim notes, tokens, view keys,
IP addresses (`$ip` is nulled and GeoIP disabled). Properties go through an allowlist
(`source`, `rail`, `role`, `method`) and each value must be a short lowercase identifier, so an
amount, address or email cannot pass even if a caller passes one by mistake.

## Events

| Event | Fired when | Where | Properties |
|---|---|---|---|
| `signup_completed` | A new workspace is provisioned | `lib/auth/signup.ts` (`completeSignup`, used by the page and the API) | — |
| `teammate_invited` | An admin invites a teammate | `POST /api/team/invitations` | — |
| `employee_added` | HR onboards an employee | `POST /api/hr/employees` | — |
| `treasury_deposited` | A deposit into the private pool succeeds | `POST /api/pool/deposit` | `rail` |
| `payroll_run_created` | A new payroll run is created (not on re-preview) | `POST /api/payroll/runs` | — |
| `payroll_run_approved` | A run is approved (maker-checker) | `POST /api/payroll/runs/[id]/approve` | — |
| `payroll_run_executed` | An approved run is executed | `POST /api/payroll/runs/[id]/execute` | — |
| `payment_created` | A one-off payment is created | `POST /api/payments` (session or API key) | `source` (`app` / `api`) |
| `receipt_downloaded` | A receipt PDF is generated for download | `POST /api/payments/[id]/receipt/pdf` | — |
| `disclosure_link_created` | A disclosure link is minted | `POST /api/payments/[id]/disclosure-link` | — |
| `portal_activated` | An employee activates their portal account | `lib/employee/activation.ts` (`activateEmployee`) | — |
| `claim_completed` | A recipient completes a claim | `lib/receiver/claim.ts` (`submitClaim`) | `method` (`wallet` / `bank`) |

## Session replay

Added in #327 to see where testers get stuck. Off unless `ENABLE_SESSION_REPLAY=true` and
`POSTHOG_KEY` is set; it does not depend on `ENABLE_ANALYTICS`.

- **Consent first.** A banner in the signed-in workspace asks once. Before Accept, and after
  Decline, no PostHog code is loaded and no request is made. The choice is kept per user for 180
  days (cookie `trexure_replay_consent`) and can be changed at `/privacy`, linked in the sidebar.
- **Masked in the browser.** All text, all inputs and all element attributes become asterisks
  before anything is sent, except class names and style sheets. Those come from our code, hold no
  user data, and let a replay show the page's layout. Inline styles are hidden. So never build a
  class name from user data. Text with a digit in it, every input and every other attribute become four
  asterisks whatever their length, so a replay does not show how large an amount is. Console, network,
  canvas and autocapture are off (`components/replay/recorder.ts`). Page addresses are sent as templates, such as
  `/payments/[id]`.
- **Allowed pages only** (`lib/replay/pages.ts`): dashboard, payments, receipts, people list and form,
  and the reports overview, FX and yield. A new page is not recorded until it is added there.
- **Through our own address.** The browser sends recordings to `/api/replay`, so the CSP stays
  `connect-src 'self'`. The relay needs a session and an accepted choice, takes at most 2 MB per
  request and 120 requests a minute per user, and passes on the body only: no cookies, IP address or
  browser headers. It answers PostHog's remote config itself, so nothing can be switched on from
  the PostHog dashboard.
- **Identity.** A random id per tab, not linked to the user or workspace ids used for events.
- **Checking it.** `pnpm test:replay` records a real browser session on seeded data, decodes it and
  fails if any readable word, id, hash or address is in it. Run it after updating `posthog-js` or
  changing the recorder; the version is pinned for that reason.

To switch it on: turn on session replay in the PostHog project, set `ENABLE_SESSION_REPLAY=true` on
`web`, then accept the banner once and check that a masked recording appears.

## Setup

1. Create a PostHog Cloud project (US or EU; the region can't be changed later). In the project
   settings, turn off autocapture. Leave session replay off unless you use it (below).
2. Copy the **Project API key** (`phc_…`).
3. Set on the environment (locally in `.env`, on Railway on `trexure-app`):
   ```
   ENABLE_ANALYTICS=true
   POSTHOG_KEY=phc_…
   POSTHOG_HOST=https://eu.i.posthog.com   # or https://us.i.posthog.com
   ```
4. In PostHog, build the alpha-test funnel:
   `signup_completed` → `employee_added` → `treasury_deposited` → `payroll_run_created` →
   `payroll_run_approved` → `payroll_run_executed` → `receipt_downloaded`.
   Side steps worth their own insights: `teammate_invited`, `payment_created`,
   `disclosure_link_created`, `portal_activated`, `claim_completed`.

## Adding an event

Add it to `ANALYTICS_EVENTS`, call `track(event, { tenantId, userId })` only after the action has succeeded,
add a row to the table above (a test checks every event is documented), and never pass a
property outside the allowlist.
