import { applyJsonEtag } from "../utils/core/jsonEtag";

/**
 * The weak ETag of the hot GETs that ask for it (markJsonEtag, REC-12),
 * applied to their answer just before it is sent.
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("beforeResponse", (event, response) => {
    applyJsonEtag(event, response);
  });
});
