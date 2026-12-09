import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import {
  focusInClosingDialog,
  focusLost,
  nowDecisionTarget,
} from "./decisionFocus";

/** «Ahora en debate» on E12, a queue row and a confirmation closing. */
function page() {
  const { document } = parseHTML(`<!doctype html><html><body>
    <div data-session-now-amendment="a1">
      <h3 data-session-now-title tabindex="-1">E12</h3>
      <button data-session-next-step>Siguiente: E13</button>
    </div>
    <div id="session-amendment-a2" tabindex="-1"></div>
    <button id="off" disabled>x</button>
    <div role="dialog" data-state="closed"><button id="in">ok</button></div>
  </body></html>`);
  return document as unknown as Document;
}

describe("the focus after a decision in the console (ACC-4)", () => {
  it("tells when a decision lost the focus", () => {
    const document = page();
    const title = document.querySelector("[data-session-now-title]");
    expect(focusLost(null, document.body)).toBe(true);
    expect(focusLost(document.body, document.body)).toBe(true);
    expect(focusLost(document.getElementById("off"), document.body)).toBe(true);
    expect(focusLost(document.getElementById("in"), document.body)).toBe(false);
    expect(focusLost(title, document.body)).toBe(false);
    // A button the decision took off the page.
    const next = document.querySelector("[data-session-next-step]")!;
    next.remove();
    expect(focusLost(next, document.body)).toBe(true);
    expect(
      focusLost(
        { isConnected: false, matches: () => false } as unknown as Element,
        document.body,
      ),
    ).toBe(true);
  });

  it("waits while the focus is in a dialog that is closing", () => {
    const document = page();
    expect(focusInClosingDialog(document.getElementById("in"))).toBe(true);
    expect(
      focusInClosingDialog(document.querySelector("[data-session-now-title]")),
    ).toBe(false);
    expect(focusInClosingDialog(null)).toBe(false);
  });

  it("finds the next step of «Ahora en debate», else its title", () => {
    const document = page();
    const title = document.querySelector("[data-session-now-title]");
    const next = document.querySelector("[data-session-next-step]")!;
    expect(nowDecisionTarget(document, "a1")).toBe(next);
    next.setAttribute("disabled", "");
    expect(nowDecisionTarget(document, "a1")).toBe(title);
    next.remove();
    expect(nowDecisionTarget(document, "a1")).toBe(title);
    // «Ahora en debate» shows another amendment now.
    expect(nowDecisionTarget(document, "zz")).toBe(null);
  });
});
