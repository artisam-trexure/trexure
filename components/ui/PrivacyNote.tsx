import type { JSX } from "react";

/**
 * Tells people about analytics where they first meet it (#327). Opens in a new
 * tab: a claim or activation page is reached with a one-time link, so leaving it
 * would lose the way back.
 */
export function PrivacyNote({ className = "" }: { className?: string }): JSX.Element {
  return (
    <p className={`text-body-sm text-on-surface-variant ${className}`.trim()}>
      We record which steps are completed, to improve Trexure.{" "}
      <a href="/privacy" target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2 hover:no-underline">
        Privacy
      </a>
    </p>
  );
}
