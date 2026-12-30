import type { Metadata } from "next";
import Link from "next/link";
import type { JSX, ReactNode } from "react";
import { AnalyticsChoice } from "@/components/analytics/AnalyticsChoice";
import { Logo } from "@/components/ui/Logo";
import { storageLocation } from "@/lib/analytics";
import { analyticsConsent, analyticsOffered } from "@/lib/analytics/server";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";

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

/** What Trexure records about its use, in plain words (#327). Public: it holds no account data. */
export default async function PrivacyPage(): Promise<JSX.Element> {
  const user = analyticsOffered() ? await getSessionUser() : null;
  const location = storageLocation(env.POSTHOG_HOST);

  return (
    <main className="mx-auto max-w-2xl space-y-stack-lg px-4 py-10">
      <Link href="/" aria-label="Back to Trexure" className="block"><Logo /></Link>
      <h1 className="font-geist text-headline-lg text-on-surface">Privacy</h1>
      <p className="text-body-md text-on-surface-variant">
        What Trexure records about how it is used, and why. Trexure is run by Artisam Labs. For anything about privacy, write
        to <a href={`mailto:${CONTACT}`} className={link}>{CONTACT}</a>.
      </p>

      <Section title="Your choice">
        <p>
          Product analytics is optional. We use it to see which steps people complete and where they get stuck, so that we can
          improve Trexure. We ask you once, in the workspace, and nothing is sent unless you accept.
        </p>
        <p>
          You can withdraw your consent at any time, on this page while you are signed in. If you decline or withdraw,
          everything in Trexure works the same. We ask again after 180 days, in another browser, or after someone else makes
          their choice in this one.
        </p>
        {user && <AnalyticsChoice userId={user.id} initialConsent={await analyticsConsent(user)} />}
      </Section>

      <Section title="If you accept: steps you complete">
        <p>Our server records that you did one of these, and when:</p>
        <ul className={list}>
          <li>invited a teammate or added an employee</li>
          <li>put money in the private pool or created a payment</li>
          <li>created, approved or paid a payroll run</li>
          <li>downloaded a receipt or created a proof link</li>
        </ul>
        <p>Each record has an internal id for you and one for your workspace.</p>
      </Section>

      <Section title="If you accept: session recording">
        <p>
          When session recording is on, a recording shows how a page was used: where the pointer moved, what was clicked and
          scrolled, and which page came next. Before it leaves your browser, all text, everything you type, and the details
          attached to page elements are replaced with asterisks; only the layout and colours stay visible. Page addresses are
          sent without the ids in them.
        </p>
        <p>
          Only the dashboard, payments, receipts, the people list and the form to add a person, and some reports are recorded.
          Sign-in, payroll, a person’s details, private transfers, settings, claim pages and the employee portal never are.
        </p>
        <p>
          With a recording go the times, the size of your window and a random id for the browser tab. That id is not linked to
          your account.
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

      <Section title="Cookies">
        <p>
          We set only cookies the site needs: one that keeps you signed in, one that protects forms against misuse, and one that
          remembers your choice about analytics. We use no advertising or tracking cookies.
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
