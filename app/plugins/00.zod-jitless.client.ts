import { config } from "zod/v4/core";

/**
 * Zod compiles an object schema's parser with `new Function` unless told
 * not to, and first probes whether it may: our CSP's `script-src` has no
 * `'unsafe-eval'` (nuxt.config.ts), so the probe is a CSP violation the
 * browser reports, and the compiled parser is never used anyway. The probe
 * runs when a `z.object` is built, which is when a schema module is
 * evaluated, so the switch is set here, at this module's top level: the
 * plugins are evaluated before any route chunk, and none of them builds a
 * schema. Only the `config` of `zod/v4/core` is imported, which leaves the
 * rest of zod in the chunks of the forms that validate with it. The server
 * keeps the compiled parsers.
 */
config({ jitless: true });

export default defineNuxtPlugin(() => {});
