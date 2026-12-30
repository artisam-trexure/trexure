import { expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  ENABLE_ANALYTICS: false,
  ENABLE_SESSION_REPLAY: false,
  POSTHOG_KEY: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { analyticsOffered, replayToken } from "./server";

it.each([
  { events: true, replay: false, key: "phc_x", offered: true, token: null },
  { events: false, replay: true, key: "phc_x", offered: true, token: "phc_x" },
  { events: true, replay: true, key: "phc_x", offered: true, token: "phc_x" },
  { events: false, replay: false, key: "phc_x", offered: false, token: null },
  { events: true, replay: true, key: undefined, offered: false, token: null },
])("events $events, replay $replay, key $key: asks $offered, recorder key $token", ({ events, replay, key, offered, token }) => {
  Object.assign(env, { ENABLE_ANALYTICS: events, ENABLE_SESSION_REPLAY: replay, POSTHOG_KEY: key });
  expect(analyticsOffered()).toBe(offered);
  expect(replayToken()).toBe(token);
});
