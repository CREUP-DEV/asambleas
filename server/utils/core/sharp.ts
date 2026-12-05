import type Sharp from "sharp";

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
 */
export function loadSharp(): Promise<typeof Sharp> {
  loading ??= import("sharp").then(({ default: sharp }) => {
    sharp.cache(false);
    sharp.concurrency(1);
    return sharp;
  });
  return loading;
}
