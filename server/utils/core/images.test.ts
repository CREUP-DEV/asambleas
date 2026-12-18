import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  SQUARE_PHOTO,
  acceptedImageFormat,
  renderSquareWebp,
  sniffImageFormat,
} from "./images";

const drawn = (format: "png" | "jpeg" | "gif" | "webp" | "tiff" | "avif") =>
  sharp({
    create: { width: 12, height: 6, channels: 3, background: "#792225" },
  })
    [format]()
    .toBuffer();

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="6"><rect width="12" height="6"/></svg>',
);

describe("sniffImageFormat (ARQ-40)", () => {
  it("tells each format by its bytes, TIFF too", async () => {
    for (const format of [
      "png",
      "jpeg",
      "gif",
      "webp",
      "tiff",
      "avif",
    ] as const) {
      expect(sniffImageFormat(await drawn(format))).toBe(format);
    }
    expect(sniffImageFormat(Buffer.from("MM\x00*....", "latin1"))).toBe("tiff");
    expect(sniffImageFormat(SVG)).toBe("svg");
    expect(sniffImageFormat(Buffer.from([0xff, 0xd8, 0x00]))).toBeNull();
    expect(sniffImageFormat(Buffer.alloc(0))).toBeNull();
  });

  it("takes only the formats the caller names", async () => {
    const png = await drawn("png");
    expect(acceptedImageFormat(png, new Set(["png"]))).toBe("png");
    expect(acceptedImageFormat(png, new Set(["jpeg"]))).toBeNull();
    expect(acceptedImageFormat(SVG, new Set(["png", "jpeg"]))).toBeNull();
  });
});

describe("renderSquareWebp (ARQ-40)", () => {
  it("draws a photo as Sala and the accounts always did", async () => {
    // The values seating/images.ts and auth/avatars.ts drew with before
    // the drawing moved here.
    expect(SQUARE_PHOTO).toEqual({
      accepted: new Set(["jpeg", "png", "webp", "avif"]),
      fit: "cover",
      side: 192,
      maxInputPixels: 40_000_000,
    });
    const out = await renderSquareWebp(await drawn("png"), SQUARE_PHOTO);
    expect(await sharp(out!).metadata()).toMatchObject({
      format: "webp",
      width: 192,
      height: 192,
      hasAlpha: false,
    });
    expect(await renderSquareWebp(await drawn("gif"), SQUARE_PHOTO)).toBeNull();
  });

  it("never draws an SVG without its process's settings", async () => {
    expect(
      await renderSquareWebp(SVG, {
        ...SQUARE_PHOTO,
        accepted: new Set(["svg"]),
        fit: "contain",
      }),
    ).toBeNull();
  });
});
