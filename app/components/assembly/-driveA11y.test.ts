import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * What a screen reader hears from the Drive panel and the signing panel
 * (DRV-10, DRV-11): a link that opens another tab says so in its
 * accessible name (`document.file.opensNewTab`, as FileUpload.vue does),
 * since its icon is hidden; a loading skeleton is a status with its words
 * (`common.loading`), only the bars themselves hidden.
 */
const componentsDir = fileURLToPath(new URL("..", import.meta.url));

function source(...path: string[]): string {
  return readFileSync(join(componentsDir, ...path), "utf8");
}

/** Every opening tag of the template, quotes respected. */
function openingTags(template: string): string[] {
  const tags: string[] = [];
  for (const match of template.matchAll(/<[A-Za-z][\w-]*/g)) {
    let quote: string | null = null;
    let end = match.index! + match[0].length;
    for (; end < template.length; end += 1) {
      const char = template[end]!;
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
    }
    tags.push(template.slice(match.index!, end + 1));
  }
  return tags;
}

function templateOf(file: string): string {
  const start = file.indexOf("<template>");
  expect(start).toBeGreaterThan(-1);
  return file.slice(start);
}

const files = {
  drive: source("assembly", "DrivePanel.vue"),
  signing: source("signing", "Panel.vue"),
};

describe("links to another tab", () => {
  it.each(Object.entries(files))("%s names the new tab", (_name, file) => {
    const blank = openingTags(templateOf(file)).filter((tag) =>
      tag.includes('target="_blank"'),
    );
    expect(blank.length).toBeGreaterThan(0);
    for (const tag of blank) {
      expect(tag, tag).toMatch(/:aria-label="[^"]*opensNewTab/);
    }
  });
});

describe("the Drive panel's loading", () => {
  it("is a status with its words, the skeletons alone hidden", () => {
    const template = templateOf(files.drive);
    const tags = openingTags(template);
    const skeletons = tags.filter((tag) => tag.startsWith("<USkeleton"));
    expect(skeletons.length).toBeGreaterThanOrEqual(5);
    for (const tag of skeletons) expect(tag).toContain('aria-hidden="true"');
    // No container hides what it holds: only the skeletons are hidden.
    const hidden = tags.filter(
      (tag) =>
        tag.includes('aria-hidden="true"') &&
        !tag.startsWith("<USkeleton") &&
        !tag.startsWith("<UIcon"),
    );
    expect(hidden).toEqual([]);
    const statuses = [
      ...template.matchAll(/role="status">\s*<span class="sr-only">([^<]*)</g),
    ];
    expect(statuses.map((match) => match[1]!.trim())).toEqual([
      '{{ t("common.loading") }}',
      '{{ t("common.loading") }}',
    ]);
  });
});
