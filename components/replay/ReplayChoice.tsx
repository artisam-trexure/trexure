"use client";

import { useRouter } from "next/navigation";
import { useState, type JSX } from "react";
import { Button } from "@/components/ui/Button";
import { consentCookie, type ReplayConsent } from "@/lib/replay/consent";

/** Shows and changes the choice about session recording, on the privacy page (#327). */
export function ReplayChoice({
  userId,
  initialConsent,
}: {
  userId: string;
  initialConsent: ReplayConsent | null;
}): JSX.Element {
  const router = useRouter();
  const [consent, setConsent] = useState(initialConsent);

  const choose = (choice: ReplayConsent) => {
    document.cookie = consentCookie(choice, userId);
    setConsent(choice);
    router.refresh(); // so the workspace pages are rendered with the new choice
  };
  return (
    <div className="mt-4 rounded-xl border border-outline-variant bg-surface p-5">
      <p role="status" className="text-body-md font-medium text-on-surface">
        Session recording is {consent === "accepted" ? "on" : "off"} for you.
      </p>
      <Button
        variant="secondary"
        className="mt-3"
        onClick={() => choose(consent === "accepted" ? "declined" : "accepted")}
      >
        {consent === "accepted" ? "Turn off" : "Turn on"}
      </Button>
    </div>
  );
}
