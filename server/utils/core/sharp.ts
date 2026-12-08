import type Sharp from "sharp";
import { logError } from "./logger";

let loading: Promise<typeof Sharp> | null = null;

/**
 * sharp, loaded the first time an image is drawn rather than at boot: the
 * modules that use it (seating images, avatars, document images, the
 * signature on a signed PDF) are reached from boot plugins, and most of the
 * time no image is being drawn.
 *
 * Each image is read once and written once, so libvips's operation cache
 * (up to 50 MB by default) would hold only pictures already done: it is
 * off. One thread per image (the default is one per core the container
 * sees) keeps an image's buffers to one copy on the 1 vCPU, 640 MB box; the
 * images are small (192 px avatars, signatures, document pictures).
 *
 * A sharp that does not load (a broken build of its binaries) no longer
 * fails the boot, so it is logged here (`sharp.load`) and rejects, and the
 * next image tries again (ARR-2). Callers load it outside the `try` that
 * reads an image: a load failure is a 500 or a job retried, never an image
 * blamed on its file.
 */
export function loadSharp(): Promise<typeof Sharp> {
  loading ??= import("sharp").then(
    ({ default: sharp }) => {
      sharp.cache(false);
      sharp.concurrency(1);
      return sharp;
    },
    (error: unknown) => {
      loading = null;
      // Whole, message included: that is the diagnosis (a missing libvips
      // binary, the runtime it was built for), and an import carries no
      // query parameters or user data.
      logError("sharp.load", error);
      throw error;
    },
  );
  return loading;
}
