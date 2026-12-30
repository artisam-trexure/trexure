import { expect, it } from "vitest";
import { maskAttribute, maskText, RECORDER_CONFIG } from "./recorder";

it("keeps only the layout of an element readable", () => {
  expect(maskAttribute("class", "flex p-4")).toBe("flex p-4");
  expect(maskAttribute("_cssText", ".p-4{padding:1rem}")).toBe(".p-4{padding:1rem}");
  for (const name of ["title", "href", "value", "aria-label", "style", "id", "data-full-value", "src", "a-new-one"]) {
    expect(maskAttribute(name, "Maria 42")).toBe("****");
  }
});

it("does not show how large an amount is", () => {
  const { maskTextFn, maskInputFn } = RECORDER_CONFIG.session_recording;
  for (const mask of [maskTextFn, maskInputFn, (v: string) => maskAttribute("title", v)]) {
    expect(mask("9.99 USDC")).toBe("****");
    expect(mask("1,250,000.00 USDC")).toBe("****");
    expect(mask("")).toBe("");
  }
  expect(maskText("Base salary")).toBe("**** ******");
});

it("masks all text and inputs, and lets only recordings out", () => {
  expect(RECORDER_CONFIG.session_recording).toMatchObject({ maskAllInputs: true, maskTextSelector: "*", maskAttributeFn: maskAttribute });
  expect(RECORDER_CONFIG.before_send({ event: "$pageview" } as never)).toBeNull();
});
