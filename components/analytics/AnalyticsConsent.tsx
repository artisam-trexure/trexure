"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useState, type JSX } from "react";
import { Button } from "@/components/ui/Button";
import { consentCookie, type AnalyticsConsent as Choice } from "@/lib/analytics/consent";
import { recordedPage } from "@/lib/replay/pages";
import { startRecording, stopRecording } from "./recorder";

/** Asks once about analytics (#343). Records only after a yes, and only on the allowed pages (#327). */
export function AnalyticsConsent({
  token,
  userId,
  initialConsent,
}: {
  /** PostHog's key when session replay is on, else null: then only the server-side events are at stake. */
  token: string | null;
  userId: string;
  initialConsent: Choice | null;
}): JSX.Element | null {
  const [consent, setConsent] = useState(initialConsent);
  const record = recordedPage(usePathname()) !== null && consent === "accepted" && token !== null;

  // Layout effect: the recorder stops in the same step that puts the next page on
  // screen, before it can see any of it.
  useLayoutEffect(() => {
    if (record && token) void startRecording(token).catch(() => undefined); // a replay is never worth an error
    else stopRecording();
  }, [record, token]);
  useEffect(() => stopRecording, []);

  if (consent !== null) return null;

  const choose = (choice: Choice) => {
    document.cookie = consentCookie(choice, userId);
    setConsent(choice);
  };
  return (
    <section
      aria-label="Analytics"
      className="fixed inset-x-4 bottom-4 z-30 rounded-xl border border-outline-variant bg-surface p-5 shadow-2xl md:left-auto md:right-6 md:w-96"
    >
      <h2 className="font-geist text-headline-sm text-on-surface">Help us improve Trexure</h2>
      <p className="mt-2 text-body-sm text-on-surface-variant">
        We use optional product analytics and session replay to understand how Trexure is used. If you accept, PostHog receives
        the steps you complete, with an internal id for you and your workspace, and masked recordings of some pages. Names,
        emails, amounts and wallet addresses are never sent.
      </p>
      <p className="mt-2 text-body-sm text-on-surface-variant">
        You can change your choice at any time. Our cookies are only the ones the site needs to work. Read our{" "}
        <Link href="/privacy" className="text-primary underline underline-offset-2 hover:no-underline">Privacy page</Link>.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => choose("accepted")}>Accept analytics</Button>
        <Button variant="secondary" onClick={() => choose("declined")}>Decline</Button>
      </div>
    </section>
  );
}
