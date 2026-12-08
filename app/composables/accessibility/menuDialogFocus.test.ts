import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import {
  focusOnClose,
  menuTriggerOf,
  openMenuTrigger,
} from "./menuDialogFocus";

/** A page with a «Más» menu open on its submenu, as reka renders it. */
function page() {
  const { document } = parseHTML(`<!doctype html><html><body>
    <button id="more" aria-haspopup="menu" aria-expanded="true">Más</button>
    <button id="other" aria-haspopup="menu" aria-expanded="false">⋯</button>
    <div role="menu" id="content" aria-labelledby="more">
      <div role="menuitem" id="relate">Relacionar</div>
      <div role="menuitem" id="sub" aria-haspopup="menu" aria-expanded="true">
        Transaccional
      </div>
    </div>
    <div role="menu" aria-labelledby="sub">
      <div role="menuitem" id="compose">Proponer una transaccional</div>
    </div>
    <div role="menu" aria-labelledby="gone">
      <div role="menuitem" id="orphan">Sin botón</div>
    </div>
    <p id="text">Texto</p>
  </body></html>`);
  return document as unknown as Document;
}

describe("the focus back to a menu's button (E-026, ACC-4)", () => {
  it("finds the button of an item's menu, through its submenus", () => {
    const document = page();
    const more = document.getElementById("more");
    expect(menuTriggerOf(document.getElementById("relate"), document)).toBe(
      more,
    );
    expect(menuTriggerOf(document.getElementById("compose"), document)).toBe(
      more,
    );
    // Not in a menu, or a menu whose button is not on the page.
    expect(menuTriggerOf(document.getElementById("text"), document)).toBe(null);
    expect(menuTriggerOf(document.getElementById("orphan"), document)).toBe(
      null,
    );
    expect(menuTriggerOf(null, document)).toBe(null);
  });

  it("reads the menu open now from the focus, else the expanded button", () => {
    const document = page();
    const more = document.getElementById("more");
    const at = (id: string | null) => ({
      activeElement: id ? document.getElementById(id) : null,
      querySelector: document.querySelector.bind(document),
      getElementById: document.getElementById.bind(document),
    });
    expect(openMenuTrigger(at("compose") as never)).toBe(more);
    // A click that left the focus elsewhere: the expanded trigger, never
    // an expanded submenu item.
    expect(openMenuTrigger(at("text") as never)).toBe(more);
    more?.setAttribute("aria-expanded", "false");
    expect(openMenuTrigger(at(null) as never)).toBe(null);
    // The menu already gave the focus back to its button.
    expect(openMenuTrigger(at("other") as never)).toBe(
      document.getElementById("other"),
    );
    expect(openMenuTrigger(at("text") as never)).toBe(null);
  });

  it("hands the focus over only to a button still on the page", () => {
    const event = { preventDefault: vi.fn() };
    const focus = vi.fn();
    expect(focusOnClose(event, { isConnected: true, focus } as never)).toBe(
      true,
    );
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();

    const later = { preventDefault: vi.fn() };
    expect(focusOnClose(later, { isConnected: false, focus } as never)).toBe(
      false,
    );
    expect(focusOnClose(later, null)).toBe(false);
    expect(later.preventDefault).not.toHaveBeenCalled();
  });
});
