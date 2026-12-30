import type { JSX } from "react";

/**
 * The privacy page, for people who are not signed in (#327). Opens in a new tab: a
 * claim or activation page is reached with a one-time link, so leaving it would
 * lose the way back.
 */
export function PrivacyLink({ className = "" }: { className?: string }): JSX.Element {
  return (
    <p className={`text-body-sm ${className}`.trim()}>
      <a href="/privacy" target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2 hover:no-underline">
        Privacy
      </a>
    </p>
  );
}
