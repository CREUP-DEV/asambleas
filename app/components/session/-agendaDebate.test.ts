import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// UXS-8 (user's decision of 2026-12-08): only a public document is debated,
// so the agenda panel's «Debatir» on one that is not (not published yet,
// or withdrawn) is not offered as if it worked on the console in control.
// It stays focusable (aria-disabled, never `disabled`, which would hide its
// tooltip from the mouse and the keyboard), says why in its tooltip, to
// screen readers and, when clicked, in a toast, and never sends the
// request. The rule itself is sessionDocumentDebateRefusal's
// (sessionModel.test.ts).
const panel = readFileSync(
  fileURLToPath(new URL("./AgendaPanel.vue", import.meta.url)),
  "utf8",
);

/** The template from «Debatir» of a document to the end of its row. */
function debateButton(): string {
  const start = panel.search(/debateRefusal\(document\) \?\?\s+t\(/);
  expect(start).toBeGreaterThan(-1);
  const end = panel.indexOf("</li>", start);
  return panel.slice(start, end);
}

/** The script's `function name(...) { ... }`, up to its closing brace. */
function scriptFunction(name: string): string {
  const start = panel.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  return panel.slice(start, panel.indexOf("\n}\n", start));
}

describe("AgendaPanel's «Debatir» on a document that is not public", () => {
  const block = debateButton();

  it("says why in its tooltip", () => {
    expect(block).toContain("t('session.agenda.debateDocument')");
  });

  it("is aria-disabled, not disabled, by the rule", () => {
    expect(block).toMatch(
      /:aria-disabled="\s*debateRefusal\(document\) !== null \|\| undefined\s*"/,
    );
    expect(block).toContain(':disabled="!session.inSession.value"');
    expect(block).not.toMatch(/:disabled="[^"]*debateRefusal/);
  });

  it("describes the reason to screen readers", () => {
    expect(block).toContain(":aria-describedby=");
    expect(block).toMatch(
      /:id="`\$\{uid\}-refused-\$\{document\.id\}`"\s+class="sr-only"/,
    );
  });

  it("is refused only on the console in control", () => {
    expect(scriptFunction("debateRefusal")).toMatch(
      /sessionDocumentDebateRefusal\(\s*document,\s*liveDocumentId\.value,\s*session\.inControl\.value,\s*\)/,
    );
  });

  it("sends nothing when refused, and says why in a toast", () => {
    expect(block).toContain('@click="debate(document)"');
    const debate = scriptFunction("debate");
    const refused = debate.slice(debate.indexOf("if (refusal === null)"));
    const sent = refused.indexOf("session.debateDocument(document)");
    const returned = refused.indexOf("return;");
    expect(sent).toBeGreaterThan(-1);
    expect(returned).toBeGreaterThan(sent);
    const after = refused.slice(returned);
    expect(after).not.toContain("debateDocument");
    expect(after).toContain("toast.add(");
    expect(after).toContain("description: refusal");
  });
});
