// Limits shared by the tests that start PDF render processes
// (server/utils/export/export.test.ts and pdfPages.test.ts). Kept out of
// server/utils so that Nitro never scans it.
import {
  PDF_RENDER_LIMITS,
  type PdfRenderLimits,
} from "../utils/export/pdfRender";

/**
 * The render's own limits, with far more time. The render process runs at a
 * lower priority than everything else (runRenderProcess), and `pnpm verify`
 * renders while it type-checks and lints, with deploy.sh building the image
 * beside it: there, a render of some 20 s alone went past the 150 s of
 * PDF_RENDER_LIMITS. These tests check what a render makes, never how fast,
 * so only a render that fails or hangs fails them; the limit itself has its
 * own test («stops a render that runs out of time»).
 */
export const RENDER_TEST_LIMITS: PdfRenderLimits = {
  ...PDF_RENDER_LIMITS,
  timeoutMs: 480_000,
};

/**
 * A test's timeout for `renders` renders with RENDER_TEST_LIMITS. The render
 * slot runs them one after another (withRenderSlot), even those a test asks
 * for at once, so each one adds its own limit.
 */
export function renderTestTimeout(renders = 1): number {
  return renders * RENDER_TEST_LIMITS.timeoutMs + 60_000;
}
