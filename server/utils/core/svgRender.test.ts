import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SVG_ENV_KEYS } from "./svgRender";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, "utf8");

/**
 * The fonts an SVG logo's <text> is drawn with in the distroless image: the
 * image names its fontconfig, the process that draws the SVG inherits that
 * name, and the fontconfig names the folder the image copies the fonts to.
 * Nothing here draws text: that needs the image (Linux, no system fonts).
 */
describe("the fonts of an SVG logo in the image", () => {
  it("reach the process that draws it", () => {
    expect(SVG_ENV_KEYS).toContain("FONTCONFIG_FILE");
  });

  it("are where the image's fontconfig says", () => {
    const dockerfile = read("Dockerfile");
    const file = /FONTCONFIG_FILE=(\S+)/.exec(dockerfile)?.[1];
    expect(file).toBe("/app/fonts/fonts.conf");
    expect(dockerfile).toMatch(
      /\/app\/deploy\/fonts\/fonts\.conf \\\s+\/app\/fonts\//,
    );
    expect(dockerfile).toContain("LiberationSans-Regular.ttf");
    const conf = read("deploy/fonts/fonts.conf");
    expect(conf).toContain("<dir>/app/fonts</dir>");
    // The image's root is read-only; /tmp is a tmpfs.
    expect(conf).toContain("<cachedir>/tmp/fontconfig</cachedir>");
  });
});
