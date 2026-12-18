import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { imageAssetId, imageFileName, processImage } from "./documentImages";
import { IMAGE_ASSET_PATTERN } from "../../../shared/types/content";

/** Uploaded pictures are checked, then written again by sharp. */

const solid = (format: "png" | "jpeg", width = 40, height = 20) =>
  sharp({
    create: { width, height, channels: 3, background: "#792225" },
  })
    [format]()
    .toBuffer();

describe("processImage", () => {
  it("keeps a PNG a PNG and a JPEG a JPEG, with their size", async () => {
    const png = await processImage(await solid("png"));
    expect(png).toMatchObject({ mimeType: "image/png", width: 40, height: 20 });
    expect((await sharp(png.data).metadata()).format).toBe("png");

    const jpeg = await processImage(await solid("jpeg"));
    expect(jpeg).toMatchObject({ mimeType: "image/jpeg", width: 40 });
    expect((await sharp(jpeg.data).metadata()).format).toBe("jpeg");
  });

  it("turns a photo upright and drops its metadata (location, camera)", async () => {
    // Stored sideways, with orientation 6: shown 20 wide and 40 tall.
    const photo = await sharp({
      create: { width: 40, height: 20, channels: 3, background: "#fff" },
    })
      .jpeg()
      .withMetadata({ orientation: 6, exif: { IFD0: { Make: "Fone" } } })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();

    const stored = await processImage(photo);
    expect(stored).toMatchObject({ width: 20, height: 40 });
    const metadata = await sharp(stored.data).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it("makes large pictures smaller, never larger", async () => {
    const large = await processImage(await solid("png", 4000, 1000));
    expect(large).toMatchObject({ width: 2400, height: 600 });
  });

  it("refuses what is not a PNG or a JPEG, or only looks like one", async () => {
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
    await expect(processImage(gif)).rejects.toMatchObject({ statusCode: 415 });

    // A PNG signature in front of something else (an HTML page, say).
    const fake = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("<html><script>alert(1)</script></html>"),
    ]);
    await expect(processImage(fake)).rejects.toMatchObject({ statusCode: 415 });
  });
});

describe("processImage for a Word file's pictures", () => {
  const coloured = (format: "gif" | "webp" | "tiff") =>
    sharp({
      create: { width: 30, height: 10, channels: 3, background: "#792225" },
    })
      [format]()
      .toBuffer();

  it("takes GIF, WebP and TIFF, written again as PNG", async () => {
    for (const format of ["gif", "webp", "tiff"] as const) {
      const input = await coloured(format);
      // An upload never takes them.
      await expect(processImage(input)).rejects.toMatchObject({
        statusCode: 415,
      });
      const stored = await processImage(input, "import");
      expect(stored).toMatchObject({
        mimeType: "image/png",
        width: 30,
        height: 10,
      });
      expect((await sharp(stored.data).metadata()).format).toBe("png");
    }
  });

  it("still refuses what sharp cannot read (Office's EMF, SVG)", async () => {
    const emf = Buffer.from([0x01, 0, 0, 0, 0x6c, 0, 0, 0, 0, 0, 0, 0]);
    await expect(processImage(emf, "import")).rejects.toMatchObject({
      statusCode: 415,
    });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(processImage(svg, "import")).rejects.toMatchObject({
      statusCode: 415,
    });
  });
});

describe("imageAssetId", () => {
  it("is the same for the same picture and document, a valid asset id", () => {
    const picture = Buffer.from("picture");
    const id = imageAssetId("doc1", picture);
    expect(id).toMatch(IMAGE_ASSET_PATTERN);
    expect(imageAssetId("doc1", Buffer.from("picture"))).toBe(id);
    // Another document, or another picture, never shares it.
    expect(imageAssetId("doc2", picture)).not.toBe(id);
    expect(imageAssetId("doc1", Buffer.from("picturf"))).not.toBe(id);
  });
});

describe("imageFileName", () => {
  it("names a stored image by its id and type only", () => {
    expect(imageFileName("q8w2e9r1t7y3u6i4o0p5a2s8", "image/png")).toBe(
      "q8w2e9r1t7y3u6i4o0p5a2s8.png",
    );
    expect(imageFileName("q8w2e9r1t7y3u6i4o0p5a2s8", "image/gif")).toBeNull();
    expect(imageFileName("../../etc/passwd", "image/png")).toBeNull();
  });
});

/**
 * What each source takes, pinned before the format check moved onto
 * `sniffImageFormat` (core/images.ts, ARQ-40 step 2, owner's decision of
 * 2026-12-16: the same images as before). A format refused by its bytes
 * reads «Solo se admiten imágenes PNG o JPEG»; one taken that sharp cannot
 * draw reads «No se ha podido leer la imagen».
 */
describe("processImage: the formats each source takes", () => {
  const FORMAT_REFUSED = "Solo se admiten imágenes PNG o JPEG";
  const UNREADABLE = "No se ha podido leer la imagen";
  const drawn = (format: "png" | "jpeg" | "gif" | "webp" | "tiff" | "avif") =>
    sharp({
      create: { width: 16, height: 8, channels: 3, background: "#792225" },
    })
      [format]()
      .toBuffer();
  // An SVG sharp could draw (librsvg): refused by its bytes, never drawn.
  const svg = Buffer.from(
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8" fill="#792225"/></svg>',
  );

  it.each([
    ["png", "image/png", "image/png"],
    ["jpeg", "image/jpeg", "image/jpeg"],
    ["gif", null, "image/png"],
    ["webp", null, "image/png"],
    ["tiff", null, "image/png"],
    ["avif", null, null],
  ] as const)("%s: upload %s, import %s", async (format, upload, imported) => {
    const input = await drawn(format);
    for (const [source, expected] of [
      ["upload", upload],
      ["import", imported],
    ] as const) {
      if (expected) {
        await expect(processImage(input, source)).resolves.toMatchObject({
          mimeType: expected,
          width: 16,
          height: 8,
        });
      } else {
        await expect(processImage(input, source)).rejects.toMatchObject({
          statusCode: 415,
          message: FORMAT_REFUSED,
        });
      }
    }
  });

  it("refuses an SVG, from an upload or a Word file, by its bytes", async () => {
    for (const source of ["upload", "import"] as const) {
      await expect(processImage(svg, source)).rejects.toMatchObject({
        statusCode: 415,
        message: FORMAT_REFUSED,
      });
    }
  });

  it("refuses unknown bytes by format, and a broken picture as unreadable", async () => {
    for (const bytes of [
      Buffer.from("BM\x00\x00\x00\x00", "latin1"),
      Buffer.from([0xff, 0xd8]),
      Buffer.from([0xff, 0xd8, 0x00, 0x00]),
      Buffer.alloc(0),
    ]) {
      for (const source of ["upload", "import"] as const) {
        await expect(processImage(bytes, source)).rejects.toMatchObject({
          statusCode: 415,
          message: FORMAT_REFUSED,
        });
      }
    }
    const broken = (await drawn("png")).subarray(0, 40);
    await expect(processImage(broken)).rejects.toMatchObject({
      statusCode: 415,
      message: UNREADABLE,
    });
    const tiffHead = Buffer.from("II*\x00garbage", "latin1");
    await expect(processImage(tiffHead, "import")).rejects.toMatchObject({
      statusCode: 415,
      message: UNREADABLE,
    });
    await expect(processImage(tiffHead)).rejects.toMatchObject({
      statusCode: 415,
      message: FORMAT_REFUSED,
    });
  });
});
