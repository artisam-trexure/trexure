// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { completeSignup, checkSignupLimit } = vi.hoisted(() => ({ completeSignup: vi.fn(), checkSignupLimit: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/csrf", () => ({ assertSameOrigin: () => true, issueCsrfToken: vi.fn(), CSRF_COOKIE_NAME: "csrf" }));
vi.mock("@/lib/auth/signup", () => ({ completeSignup, checkSignupLimit }));

import { AppError } from "@/lib/http/problem";
import { SignupForm } from "./SignupForm";

const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

function submit(password: string) {
  render(<SignupForm />);
  for (const [label, v] of [["Workspace name", "Acme Studio"], ["Username", "acme"], ["Password", password]] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
}

beforeEach(() => {
  completeSignup.mockReset();
  checkSignupLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
});
afterEach(cleanup);

it("keeps the workspace name and username, but not the password, after a field error", async () => {
  submit("short1");
  await screen.findByText("Please fix the highlighted fields.");
  expect([value("Workspace name"), value("Username"), value("Password")]).toEqual(["Acme Studio", "acme", ""]);
  expect(completeSignup).not.toHaveBeenCalled();
});

it("keeps them when the username is taken", async () => {
  completeSignup.mockRejectedValue(new AppError(409, "Conflict", "That username is already taken."));
  submit("long-enough-password");
  await screen.findByText("That username is already taken.");
  expect([value("Workspace name"), value("Username"), value("Password")]).toEqual(["Acme Studio", "acme", ""]);
});

it("says how long to wait when there were too many attempts", async () => {
  checkSignupLimit.mockResolvedValue({ allowed: false, retryAfterSec: 2520 });
  submit("long-enough-password");
  await screen.findByText("Too many signup attempts. Try again in 42 minutes.");
  expect(completeSignup).not.toHaveBeenCalled();
});
