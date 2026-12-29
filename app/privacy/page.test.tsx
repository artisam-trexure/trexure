// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const env = vi.hoisted(() => ({ POSTHOG_HOST: "https://eu.i.posthog.com" }));
vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/lib/replay/server", () => ({ replayToken: () => null, replayConsent: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import PrivacyPage from "./page";

/** What people must be told under the Data Privacy Act's rules, section 34(a). */
it("says who, why, where, how long and what people can do about it", async () => {
  const { container } = render(await PrivacyPage());
  for (const text of [
    "run by Artisam Labs", "legitimate interest", "only with your consent", "in the European Union", "up to 30 days", "one year",
    "have it corrected or deleted", "you can object",
  ]) {
    expect(container.textContent!.replace(/\s+/g, " ")).toContain(text);
  }
  expect(screen.getAllByRole("link", { name: "hello@artisam.xyz" })[0]!.getAttribute("href")).toBe("mailto:hello@artisam.xyz");
  expect(screen.getByRole("link", { name: "National Privacy Commission" })).toBeTruthy();
});
