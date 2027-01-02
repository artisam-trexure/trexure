import type { JSX, ReactNode } from "react";

import { Logo } from "@/components/ui/Logo";
import { PrivacyLink } from "@/components/ui/PrivacyLink";

export const dynamic = "force-dynamic";

/**
 * Employee pay-portal shell (#233) — deliberately NOT the tenant `(app)`
 * sidebar and not the receiver shell either. An employee sees their own pay and
 * nothing about the workspace they are paid by.
 *
 * Wraps both the unauthenticated pages (login, activate) and the session-gated
 * ones, so it must not require a session itself; the gate is the middleware plus
 * `requireEmployeeSession` in each page.
 */
export default function EmployeeLayout({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="min-h-screen bg-background text-on-surface flex flex-col">
      <header className="border-b border-outline-variant">
        <div className="mx-auto w-full max-w-3xl px-4 py-4 flex items-center gap-3">
          <Logo />
          <span className="text-label-mono uppercase tracking-widest font-bold text-primary/70">
            Your pay
          </span>
        </div>
      </header>
      <main className="flex-1">
        <div className="mx-auto w-full max-w-3xl px-4 py-8">{children}</div>
      </main>
      <footer className="mx-auto w-full max-w-3xl px-4 py-6">
        <PrivacyLink />
      </footer>
    </div>
  );
}
