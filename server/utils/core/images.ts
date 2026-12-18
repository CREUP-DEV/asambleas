import { loadSharp } from "./sharp";
import {
  SVG_RENDER_LIMITS,
  renderSvgInProcess,
  type SvgRenderLimits,
  type SvgRenderLog,
} from "./svgRender";

/**
 * Image helpers that know no feature (ARQ-40): what format a buffer holds,
 * by its bytes, and the square WebP that Sala's pictures and the accounts'
 * photos are drawn as. Each caller says which formats it takes: Sala's
 * photos and logos (seating/images.ts), the accounts' photos
 * (auth/avatars.ts), the agreements record's signatures and the images of
 * a document's text (domain/documentImages.ts).
 */

export type SourceFormat =
  | "jpeg"
  | "png"
  | "webp"
  | "avif"
  | "gif"
  | "svg"
  | "tiff";

/** The image's format by its first bytes, never by a name or a header. */
export function sniffImageFormat(input: Buffer): SourceFormat | null {
  if (input.length >= 3 && input[0] === 0xff && input[1] === 0xd8) {
    return input[2] === 0xff ? "jpeg" : null;
  }
  const head = input.subarray(0, 16).toString("latin1");
  if (head.startsWith("\u0089PNG\r\n\u001a\n")) return "png";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "webp";
  if (head.slice(4, 8) === "ftyp" && /^(avif|avis)$/.test(head.slice(8, 12))) {
    return "avif";
  }
  if (head.startsWith("II*\u0000") || head.startsWith("MM\u0000*")) {
    return "tiff";
  }
  const text = input
    .subarray(0, 1024)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (
    /^<svg[\s>]/i.test(text) ||
    (/^<\?xml/i.test(text) && /<svg[\s>]/i.test(text))
  ) {
    return "svg";
  }
  return null;
}

/** The format of `input` when `accepted` takes it, by its bytes; else null. */
export function acceptedImageFormat(
  input: Buffer,
  accepted: ReadonlySet<SourceFormat>,
): SourceFormat | null {
  const format = sniffImageFormat(input);
  return format && accepted.has(format) ? format : null;
}

export interface SquareWebpOptions {
  /** The formats taken (`acceptedImageFormat`); anything else is null. */
  accepted: ReadonlySet<SourceFormat>;
  /**
   * `cover`: a photo, turned upright as the camera said and cropped to the
   * square at its centre. `contain`: a logo, fitted whole on white, as
   * drawn. An SVG is always fitted on white.
   */
  fit: "cover" | "contain";
  /** Side of the square, in pixels. */
  side: number;
  /** Pixels sharp agrees to decode. */
  maxInputPixels: number;
  /**
   * The process that draws an SVG (renderSvgInProcess): its limits and
   * where it logs. Without it an SVG is never drawn, even if `accepted`
   * takes it.
   */
  svg?: { limits?: SvgRenderLimits; log: SvgRenderLog };
}

/**
 * A photo drawn as a 192 px square WebP: Sala's attendees and, the same
 * way, the accounts' photos (docs/auth-and-roles.md). The rasters a phone
 * or the Intranet gives.
 */
export const SQUARE_PHOTO = {
  accepted: new Set<SourceFormat>([
    "jpeg",
    "png",
    "webp",
    "avif",
  ]) as ReadonlySet<SourceFormat>,
  fit: "cover",
  side: 192,
  maxInputPixels: 40_000_000,
} as const satisfies SquareWebpOptions;

/**
 * A `side` square WebP without metadata, flattened on white (see `fit`).
 * An SVG is rasterised in a process of its own, killed when it runs out of
 * its limits. Null for anything `accepted` does not take or that cannot be
 * drawn; sharp failing to load throws.
 */
export async function renderSquareWebp(
  input: Buffer,
  options: SquareWebpOptions,
): Promise<Buffer | null> {
  const format = acceptedImageFormat(input, options.accepted);
  if (!format) return null;
  if (format === "svg") {
    if (!options.svg) return null;
    const drawn = await renderSvgInProcess(
      input,
      {
        side: options.side,
        maxInputPixels: options.maxInputPixels,
        log: options.svg.log,
      },
      options.svg.limits ?? SVG_RENDER_LIMITS,
    );
    // What came back must be the WebP asked for, nothing else.
    return drawn && sniffImageFormat(drawn) === "webp" ? drawn : null;
  }
  // Outside the try: sharp failing to load throws (a job is retried), and
  // the image is never taken for unreadable.
  const sharp = await loadSharp();
  try {
    const image = sharp(input, {
      limitInputPixels: options.maxInputPixels,
      failOn: "error",
      animated: false,
    });
    const fitted =
      options.fit === "cover"
        ? image.rotate().resize(options.side, options.side, {
            fit: "cover",
            position: "centre",
          })
        : image.resize(options.side, options.side, {
            fit: "contain",
            background: "#ffffff",
          });
    return await fitted
      .flatten({ background: "#ffffff" })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    return null;
  }
}
