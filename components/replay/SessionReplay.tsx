"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useState, type JSX } from "react";
import { Button } from "@/components/ui/Button";
import { consentCookie, type ReplayConsent } from "@/lib/replay/consent";
import { recordedPage } from "@/lib/replay/pages";
import { startRecording, stopRecording } from "./recorder";

/** Asks once, and records only after a yes and only on the allowed pages (#327). */
export function SessionReplay({
  token,
  userId,
  initialConsent,
}: {
  token: string;
  userId: string;
  initialConsent: ReplayConsent | null;
}): JSX.Element | null {
  const [consent, setConsent] = useState(initialConsent);
  const record = recordedPage(usePathname()) !== null && consent === "accepted";

  // Layout effect: the recorder stops in the same step that puts the next page on
  // screen, before it can see any of it.
  useLayoutEffect(() => {
    if (record) void startRecording(token).catch(() => undefined); // a replay is never worth an error
    else stopRecording();
  }, [record, token]);
  useEffect(() => stopRecording, []);

  if (consent !== null) return null;

  const choose = (choice: ReplayConsent) => {
    document.cookie = consentCookie(choice, userId);
    setConsent(choice);
  };
  return (
    <section
      aria-label="Session recording"
      className="fixed inset-x-4 bottom-4 z-30 rounded-xl border border-outline-variant bg-surface p-5 shadow-2xl md:left-auto md:right-6 md:w-96"
    >
      <p className="text-body-sm text-on-surface">
        May we record how you use Trexure, to see where people get stuck? All text, amounts and names are hidden before the
        recording leaves your browser. PostHog, an analytics service, stores it for us. You can change your choice at any
        time on the Privacy page.{" "}
        <Link href="/privacy" className="text-primary underline underline-offset-2 hover:no-underline">
          What is recorded
        </Link>
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => choose("accepted")}>Accept</Button>
        <Button variant="secondary" onClick={() => choose("declined")}>Decline</Button>
      </div>
    </section>
  );
}
