import type { Metadata } from "next";
import Link from "next/link";
import type { JSX, ReactNode } from "react";
import { ReplayChoice } from "@/components/replay/ReplayChoice";
import { Logo } from "@/components/ui/Logo";
import { storageLocation } from "@/lib/analytics";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { replayConsent, replayToken } from "@/lib/replay/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Privacy · Trexure" };

function Section({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="space-y-3 text-body-md text-on-surface-variant">
      <h2 className="font-geist text-headline-md text-on-surface">{title}</h2>
      {children}
    </section>
  );
}

const list = "list-disc space-y-1 pl-5";
const CONTACT = "hello@artisam.xyz";
const link = "text-primary underline underline-offset-2 hover:no-underline";

/** What Trexure measures about its use, in plain words (#327). Public: it holds no account data. */
export default async function PrivacyPage(): Promise<JSX.Element> {
  const user = replayToken() ? await getSessionUser() : null;
  const location = storageLocation(env.POSTHOG_HOST);

  return (
    <main className="mx-auto max-w-2xl space-y-stack-lg px-4 py-10">
      <Link href="/" aria-label="Back to Trexure" className="block"><Logo /></Link>
      <h1 className="font-geist text-headline-lg text-on-surface">Privacy</h1>
      <p className="text-body-md text-on-surface-variant">
        What Trexure measures about how it is used, and why. Trexure is run by Artisam Labs. For anything about privacy, write
        to <a href={`mailto:${CONTACT}`} className={link}>{CONTACT}</a>.
      </p>

      <Section title="Only if you accept: session recording">
        <p>
          A recording shows how a page was used: where the pointer moved, what was clicked and scrolled, and which page came
          next. Before it leaves your browser, all text, everything you type, and the details attached to page elements are
          replaced with asterisks; only the layout and colours stay visible. Page addresses are sent without the ids in them.
        </p>
        <p>
          Only the dashboard, payments, receipts, the people list and the form to add a person, and some reports are recorded.
          Sign-in, payroll, a person’s details, private transfers, settings, claim pages and the employee portal never are.
        </p>
        <p>
          With a recording go the times, the size of your window and a random id for the browser tab. That id is not linked to
          your account.
        </p>
        <p>
          We use recordings to see where people get stuck. We make them only with your consent, and you can withdraw it here at
          any time; recording then stops. If you decline or withdraw, everything in Trexure works the same.</p>
        {user && <ReplayChoice userId={user.id} initialConsent={await replayConsent(user)} />}
      </Section>

      <Section title="Recorded for everyone">
        <p>When analytics is on, our server records that one of these happened, and when:</p>
        <ul className={list}>
          <li>a workspace was created, a teammate was invited, or an employee was added</li>
          <li>money was put in the private pool, or a payment was created</li>
          <li>a payroll run was created, approved or paid</li>
          <li>a receipt was downloaded, or a proof link was created</li>
          <li>an employee opened their portal account, or a recipient claimed a payment</li>
        </ul>
        <p>
          Each record has an internal id for the workspace and, for signed-in users and for employees who open their portal,
          an internal id for the person. A recipient who claims a payment is not identified. Some records also say how it was
          done: in the app or through the API, with the private pool, or to a wallet or a bank.
        </p>
        <p>
          We do this to see which steps people complete and to improve Trexure. That is our legitimate interest, so we do not
          ask for consent, but you can object: write to us and we stop recording these events for you.
        </p>
      </Section>

      <Section title="Never sent to PostHog">
        <ul className={list}>
          <li>names, emails and phone numbers</li>
          <li>amounts and currencies</li>
          <li>wallet addresses, claim links, passwords and keys</li>
          <li>your IP address</li>
        </ul>
      </Section>

      <Section title="Who stores it, and for how long">
        <p>
          PostHog, an analytics service, stores this for us{location && ` in ${location}`}. Recordings are kept for up to 30
          days and events for one year. PostHog deletes them some time after that.
        </p>
      </Section>

      <Section title="Your rights">
        <p>
          Under the Philippine Data Privacy Act you can ask what we hold about you, get a copy, have it corrected or deleted,
          object to it, and withdraw your consent. Write to{" "}
          <a href={`mailto:${CONTACT}`} className={link}>{CONTACT}</a>. You can also complain to the{" "}
          <a href="https://privacy.gov.ph" target="_blank" rel="noreferrer" className={link}>National Privacy Commission</a>.
        </p>
      </Section>
    </main>
  );
}
