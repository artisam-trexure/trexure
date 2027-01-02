// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ createPaymentAction: vi.fn() }));
import { NewPaymentForm } from "./NewPaymentForm";

afterEach(cleanup);

it("keeps the key it was first given, so a second submission is the same payment (#322)", () => {
  const key = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[name="idempotencyKey"]')!.value;
  const { container, rerender } = render(<NewPaymentForm anchors={[]} idempotencyKey="k1" />);
  rerender(<NewPaymentForm anchors={[]} idempotencyKey="k2" />);
  expect(key(container)).toBe("k1");
});
