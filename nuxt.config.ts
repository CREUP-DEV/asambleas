import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import type { NitroRouteConfig } from "nitropack/types";
import type { NuxtSecurityRouteRules } from "nuxt-security";
import {
  DOCUMENT_IMAGE_MAX_BYTES,
  DOCX_MAX_BYTES,
  PDF_MAX_BYTES,
  UPLOAD_REQUEST_MARGIN_BYTES,
} from "./shared/constants/uploads";
import { getOptionalConfigUrl } from "./shared/utils/config";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE_KEY,
  LOCALE_DEFINITIONS,
} from "./shared/constants/locales";

const isDev = process.env.NODE_ENV !== "production";

const siteUrl =
  getOptionalConfigUrl(process.env.NUXT_SITE_URL, "NUXT_SITE_URL") ||
  "http://localhost:3000";
const canonicalSiteUrl = siteUrl;
const umamiHost = getOptionalConfigUrl(
  process.env.NUXT_PUBLIC_UMAMI_HOST,
  "NUXT_PUBLIC_UMAMI_HOST",
);
const umamiId = process.env.NUXT_PUBLIC_UMAMI_WEBSITE_ID?.trim() || "";
const isUmamiConfigured = Boolean(umamiId && umamiHost);
// nuxt-umami sends each event with fetch to `${host}/api/send`, so the CSP
// lets the page reach that origin (the web does the same).
const umamiOrigin =
  isUmamiConfigured && umamiHost ? new URL(umamiHost).origin : null;

// nuxt-security keys its rate limiter on the client IP plus the route rule
// that matches (not the path), with a fixed window per bucket. The venue's
// whole room comes out of one public IP (eduroam NAT, behind Cloudflare), so
// a per-IP budget on the assembly API is a budget for the whole room, Mesa
// included: one burst of votes or a wave of SSE reconnections would answer
// 429 to everyone until the window ends. Those routes go without it (they
// all need a Google session first, `server/handlers/protectedSection.ts`).
//
// A route-level `false` wins over the global object: nuxt-security merges
// every matching rule with defu, most specific first (radix3 `matchAll`,
// reversed), and defu keeps the first non-null value. A rule under
// `/api/assemblies/**` that sets no `rateLimiter` inherits its `false`, and
// `/**` cannot bring the limiter back; one that sets an object overrides it,
// is completed from the global options (driver, headers) and counts in a
// bucket of its own (ip + that rule's pattern, shared by every assembly and
// document). `server/securityRules.test.ts` replays that resolution.
//
// The expensive endpoints keep a separate, generous bucket. Uploads (PDFs,
// DOCX imports, images, the signed convocatoria) are read whole into memory
// and only presenters and the Secretaría send them, never the whole room at
// once: 300 per 5 minutes is room for every council uploading together.
// Exports queue a PDF job each and anyone who sees the assembly may ask for
// one; the room may do it at once ("descargad el PDF"), and the bucket is
// shared by every document of every assembly, so it allows 1,000 per
// 5 minutes (about ten each for a hundred devices).
const UPLOAD_RATE_LIMIT = {
  tokensPerInterval: 300,
  interval: 300_000,
};
const EXPORT_RATE_LIMIT = {
  tokensPerInterval: 1000,
  interval: 300_000,
};
// Downloads of the documentation package (a ZIP of every published text):
// built once per state and served from disk, but each one is a large file,
// and the whole room may download it at once before the session. A bucket
// of its own, room for every device to download it a few times.
const PACKAGE_DOWNLOAD_RATE_LIMIT = {
  tokensPerInterval: 600,
  interval: 300_000,
};
// The room's cached logos and photos (Sala): one per account and attendee,
// read by the CEA, the Mesa, the Secretaría and the Presidencia only. A
// first load with an empty cache asks a few hundred each, and the browser
// keeps them for good afterwards (the name carries the version).
const SEATING_IMAGE_RATE_LIMIT = {
  tokensPerInterval: 10_000,
  interval: 300_000,
};
// The accounts' stored photos (GET /api/uploads/avatars/[file]): every
// signed-in device reads the ones of its menus and lists, so a whole room
// behind one IP may load its own photo at once and the admin lists a few
// dozen each; the browser keeps each one for good afterwards (the name
// carries the version). A bucket of its own, out of the global one.
const AVATAR_IMAGE_RATE_LIMIT = {
  tokensPerInterval: 10_000,
  interval: 300_000,
};
// The PDFs of documents, of the convocatoria and the signed ones (GET
// /api/uploads/documents, /convocations and /agreements): every reader
// asks for each one it opens, revalidates it on each visit (304) and, with
// a long PDF, asks for it in 1 MB parts (pdf.js's Range requests), so a
// room behind one IP reading the same texts would drain the global bucket.
// A bucket of its own per route.
const PDF_FILE_RATE_LIMIT = {
  tokensPerInterval: 20_000,
  interval: 300_000,
};
// A sync of the room reads the Intranet's attendees and queues their images.
// The server calls the Intranet at most once a minute per assembly, but a
// change of source starts that minute again: this bucket bounds the calls
// whatever the client does. Only seating editors sync, a few at a time.
const SEATING_SYNC_RATE_LIMIT = {
  tokensPerInterval: 60,
  interval: 300_000,
};

// The copy in Google Drive (bind, preview, sync, its status): each call but
// the status reads or writes Google Drive with the server's account, whose
// quota is shared by every assembly. Only those who manage assemblies call
// them, a few at a time: a bucket of its own bounds the calls to Google
// whatever the client does.
const DRIVE_RATE_LIMIT = {
  tokensPerInterval: 120,
  interval: 300_000,
};

// The request size limit of a PDF upload (a document's PDF, the
// convocatoria, a signed document or acta): `PDF_MAX_BYTES` plus the
// margin, so the handler's 413 with the figure answers first.
// `server/securityRules.test.ts` reads every handler's limit from the
// source and fails if a rule does not sit above it.
const PDF_UPLOAD_REQUEST_MAX_BYTES =
  PDF_MAX_BYTES + UPLOAD_REQUEST_MARGIN_BYTES;

const routeRules = {
  "/admin/**": {
    headers: {
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  },
  "/api/**": {
    headers: {
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  },
  // Whole documents travel as JSON blocks (drafts, amendments), and
  // DOCX imports and PDFs go up as multipart. nuxt-security's defaults (2 MB
  // JSON, 8 MB uploads) would answer 413 before the handlers' own limits.
  "/api/assemblies/**": {
    security: {
      rateLimiter: false,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes: 8_000_000,
      },
    },
  },
  "/api/assemblies/*/documents/*/import": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes:
          DOCX_MAX_BYTES + UPLOAD_REQUEST_MARGIN_BYTES,
      },
    },
  },
  "/api/assemblies/*/documents/*/file": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes: PDF_UPLOAD_REQUEST_MAX_BYTES,
      },
    },
  },
  // Above the handler's own limit, so its 413 (with the figure) answers
  // first, not the module's bare one.
  "/api/assemblies/*/documents/*/images": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes:
          DOCUMENT_IMAGE_MAX_BYTES + UPLOAD_REQUEST_MARGIN_BYTES,
      },
    },
  },
  "/api/assemblies/*/convocation": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes: PDF_UPLOAD_REQUEST_MAX_BYTES,
      },
    },
  },
  // The signed acta de acuerdos goes up as a PDF, like the convocatoria.
  "/api/assemblies/*/agreements-record/signing/signed": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes: PDF_UPLOAD_REQUEST_MAX_BYTES,
      },
    },
  },
  // Preparing the acta de acuerdos to sign renders its PDF: the exports'
  // bucket.
  "/api/assemblies/*/agreements-record/signing": {
    security: {
      rateLimiter: EXPORT_RATE_LIMIT,
    },
  },
  // A document signed goes up as a PDF too, like the acta de acuerdos.
  "/api/assemblies/*/documents/*/signing/signed": {
    security: {
      rateLimiter: UPLOAD_RATE_LIMIT,
      requestSizeLimiter: {
        maxRequestSizeInBytes: 6_000_000,
        maxUploadFileRequestInBytes: PDF_UPLOAD_REQUEST_MAX_BYTES,
      },
    },
  },
  // Preparing a document to sign renders its PDF and calls the Intranet:
  // the exports' bucket.
  "/api/assemblies/*/documents/*/signing": {
    security: {
      rateLimiter: EXPORT_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/documents/*/export": {
    security: {
      rateLimiter: EXPORT_RATE_LIMIT,
    },
  },
  // Asking for the documentation package may queue a build: the export
  // requests' bucket. Its status, polled while it builds, stays off.
  "/api/assemblies/*/package": {
    security: {
      rateLimiter: EXPORT_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/package/download": {
    security: {
      rateLimiter: PACKAGE_DOWNLOAD_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/seating/images/*": {
    security: {
      rateLimiter: SEATING_IMAGE_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/seating/sync": {
    security: {
      rateLimiter: SEATING_SYNC_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/drive": {
    security: {
      rateLimiter: DRIVE_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/drive/folder": {
    security: {
      rateLimiter: DRIVE_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/drive/preview": {
    security: {
      rateLimiter: DRIVE_RATE_LIMIT,
    },
  },
  "/api/assemblies/*/drive/sync": {
    security: {
      rateLimiter: DRIVE_RATE_LIMIT,
    },
  },
  "/api/uploads/avatars/*": {
    security: {
      rateLimiter: AVATAR_IMAGE_RATE_LIMIT,
    },
  },
  "/api/uploads/documents/*": {
    security: {
      rateLimiter: PDF_FILE_RATE_LIMIT,
    },
  },
  "/api/uploads/convocations/*": {
    security: {
      rateLimiter: PDF_FILE_RATE_LIMIT,
    },
  },
  "/api/uploads/agreements/*": {
    security: {
      rateLimiter: PDF_FILE_RATE_LIMIT,
    },
  },
  // Export status polling and downloads: authenticated and owner-checked,
  // and polled by every device that asked for a PDF.
  "/api/exports/**": {
    security: {
      rateLimiter: false,
    },
  },
  // The account's own data (`/api/me`, `/api/me/work`, `/api/me/activity`):
  // every device in the room reads it on each page and the overview refetches
  // `/api/me/work` on live events, so it goes without the per-IP limiter too.
  // radix3 matches `/api/me` itself here, never `/api/members`.
  "/api/me/**": {
    security: {
      rateLimiter: false,
    },
  },
  "/_nuxt/**": {
    headers: {
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  },
  // The projection is in Spanish only (ACC-7): a link or an open tab with a
  // language prefix, which reloads itself on a deploy, goes to it. Temporary
  // (307), never cached.
  ...Object.fromEntries(
    LOCALE_DEFINITIONS.filter(({ code }) => code !== DEFAULT_LOCALE).map(
      ({ code }) => [`/${code}/proyeccion/**`, { redirect: "/proyeccion/**" }],
    ),
  ),
} satisfies Record<
  string,
  NitroRouteConfig & { security?: NuxtSecurityRouteRules }
>;

const adminHandler = "./server/handlers/adminSection.ts";
const protectedHandler = "./server/handlers/protectedSection.ts";

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: "2026-04-09",
  devtools: { enabled: isDev },
  // A single-page app: every page sits behind the Google sign-in, so
  // rendering it on the server bought no indexing and cost the VPS a Vue
  // render (and its memory) on every load. Nitro still serves the shell, so
  // server/middleware/csrfCookie.ts still issues the CSRF cookie on it and
  // nuxt-security still puts its nonce in it.
  ssr: false,
  // The shell's own language and title, until the app mounts and sets the
  // reader's (app.vue, the layout's titleTemplate): with no server render,
  // the first paint is this page and app/spa-loading-template.html.
  app: {
    head: { htmlAttrs: { lang: "es" }, title: "Asambleas CREUP" },
  },
  future: { compatibilityVersion: 4 },
  // Server sourcemaps only in development: production never starts Node with
  // --enable-source-maps, so nothing read them, and writing them slowed the
  // server and Nitro bundles of every deploy's build.
  sourcemap: { server: isDev, client: false },
  // `vue-tsc -b --noEmit` (pnpm typecheck) only skips the files that did not
  // change when the projects keep incremental build info; without it every
  // check read the whole app again. The build info goes to
  // node_modules/.cache/tsc/ (the path is relative to .nuxt/), beside
  // tsconfig.scripts.json's and ESLint's cache, where CI keeps it between
  // runs, instead of Nuxt's own .nuxt/cache/typecheck/.
  typescript: {
    tsConfig: { compilerOptions: { incremental: true } },
    appTsConfig: {
      compilerOptions: {
        tsBuildInfoFile: "../node_modules/.cache/tsc/tsconfig.app.tsbuildinfo",
      },
    },
    serverTsConfig: {
      compilerOptions: {
        tsBuildInfoFile:
          "../node_modules/.cache/tsc/tsconfig.server.tsbuildinfo",
      },
    },
    sharedTsConfig: {
      compilerOptions: {
        incremental: true,
        tsBuildInfoFile:
          "../node_modules/.cache/tsc/tsconfig.shared.tsbuildinfo",
      },
    },
    nodeTsConfig: {
      compilerOptions: {
        incremental: true,
        tsBuildInfoFile: "../node_modules/.cache/tsc/tsconfig.node.tsbuildinfo",
      },
    },
  },
  vite: {
    plugins: [tailwindcss()],
    server: {
      allowedHosts: isDev
        ? ["localhost", "127.0.0.1", ".trycloudflare.com"]
        : undefined,
    },
    build: {
      rollupOptions: {
        output: {
          // Reka UI and Floating UI split by what imports them: as one
          // `vendor_reka` chunk (some 142 KB gz) every page preloaded all
          // of their components.
          manualChunks(id: string) {
            if (!id.includes("node_modules")) {
              return;
            }

            if (
              id.includes("node_modules/.pnpm/tailwind-variants") ||
              id.includes("node_modules/tailwind-variants/") ||
              id.includes("node_modules/.pnpm/tailwind-merge") ||
              id.includes("node_modules/tailwind-merge/") ||
              id.includes("node_modules/.pnpm/class-variance-authority") ||
              id.includes("node_modules/class-variance-authority/")
            ) {
              return "vendor_ui_styles";
            }
          },
        },
      },
    },
  },
  imports: {
    // Only the `use*.ts` modules under composables/ are global (with the
    // .ts files at the root of utils/, Nuxt's default); a pure module there
    // is imported by path (ARQ-6, AGENTS.md "Repository Map").
    dirs: ["composables/**/use*.ts"],
  },
  modules: [
    "nuxt-security",
    "@nuxt/ui",
    "@nuxt/eslint",
    "@nuxtjs/i18n",
    "@nuxt/icon",
    "@vueuse/nuxt",
    "@nuxt/a11y",
    ...(isUmamiConfigured ? ["nuxt-umami"] : []),
  ],

  security: {
    nonce: true,
    // What keeps the per-IP limiter: pages, `/api/auth` and the smaller
    // authenticated sections (`/api/members`, uploaded images), all in one
    // bucket per IP. Generous, since a room shares one IP; the assembly API,
    // exports and `/api/me` go without it (see the route rules above).
    rateLimiter: {
      tokensPerInterval: 12000,
      interval: 300000,
    },
    // Off on purpose. It runs FilterXSS over JSON.stringify of every GET
    // query and POST body (multipart files included, as arrays of numbers)
    // and answers 400 when anything changes: it refused plain text such as
    // "<<Ley>>", ">50 %" or "a -> b" in amendments and notes while letting
    // "<b>hola</b>" through, and froze the server for seconds on each large
    // upload. Input is validated with Zod, content is stored as blocks
    // (`blocksSchema`) and rendered escaped (`shared/utils/content/render.ts`).
    xssValidator: false,
    headers: {
      contentSecurityPolicy: {
        "default-src": ["'self'"],
        "script-src": ["'self'", "'nonce-{{nonce}}'", "'strict-dynamic'"],
        "style-src": ["'self'", "'unsafe-inline'"],
        "style-src-attr": ["'unsafe-inline'"],
        // Account photos are stored and served here (user_avatars), never
        // loaded from Google.
        "img-src": ["'self'", "data:", "blob:"],
        "font-src": ["'self'", "data:"],
        // AutoFirma (the acta de acuerdos, signed by the Secretaría from its
        // page) answers on the signer's own machine: its client script
        // talks to it over a WebSocket or HTTPS on 127.0.0.1, on a port it
        // picks. Allowed on every page: a client-side navigation keeps the
        // CSP of the page the app was loaded on.
        "connect-src": [
          "'self'",
          "https://127.0.0.1:*",
          "wss://127.0.0.1:*",
          ...(umamiOrigin ? [umamiOrigin] : []),
        ],
        // Nothing is framed: PDFs are drawn in the page (DocumentPdfPages).
        // The one frame is AutoFirma's launcher, an `afirma:` link its
        // client script opens in a hidden iframe. Only Nuxt DevTools, in
        // development, frames a page of our own.
        "frame-src": isDev ? ["'self'", "afirma:"] : ["afirma:"],
        // pdf.js draws every PDF in a worker of our own origin
        // (DocumentPdfPages).
        "worker-src": ["'self'", "blob:"],
        "frame-ancestors": ["'none'"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "form-action": ["'self'"],
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: "cross-origin",
      strictTransportSecurity: {
        maxAge: 31536000,
        includeSubdomains: true,
      },
      xContentTypeOptions: "nosniff",
      xFrameOptions: "DENY",
      referrerPolicy: "strict-origin-when-cross-origin",
      // nuxt-security's default also sends `fullscreen=()`, which keeps the
      // page itself out of full screen: the projection's button needs it.
      permissionsPolicy: {
        camera: [],
        microphone: [],
        geolocation: [],
        fullscreen: ["self"],
      },
    },
  },

  // Nuxt UI's colours plus `sectorial`, the green that marks a sectorial's
  // acronym (`CommonMemberBadge`; palette and steps in main.css). Every font
  // that is loaded is self-hosted (fonts.css and main.css), so Nuxt UI does
  // not install @nuxt/fonts, which would fetch from Google at build time.
  // `font-mono` is the system monospace (main.css); no other family is
  // named without being loaded.
  ui: {
    fonts: false,
    theme: {
      colors: [
        "primary",
        "secondary",
        "success",
        "info",
        "warning",
        "error",
        "sectorial",
      ],
    },
  },

  // Lucide for every icon; a brand or a flag it lacks goes as an SVG in
  // app/assets/icons, the `local` collection (i-local-<file name>), never as
  // another Iconify collection (AGENTS.md, "Dependencies").
  icon: {
    provider: "server",
    fallbackToApi: false,
    collections: ["lucide"],
    serverBundle: {
      collections: ["lucide"],
    },
    // Every Lucide icon the app names goes in the client bundle (NAV-7):
    // with no server render, each one not bundled was fetched from
    // /api/_nuxt_icon the first time it showed. The scan reads `.ts` too
    // (shared/ holds icons by name, as the activity's), and the icons named
    // by a template (the editor's `i-lucide-align-${align}`) are listed. The
    // `local` flags stay on the endpoint: the Valencian one alone is 11 KB
    // gz, for a menu few open. The endpoint stays the fallback.
    clientBundle: {
      scan: {
        globInclude: ["app/**/*.{vue,ts}", "shared/**/*.ts"],
        globExclude: ["node_modules", "dist", ".*", "**/*.test.ts"],
        ignoreCollections: ["local"],
      },
      icons: ["lucide:align-left", "lucide:align-center", "lucide:align-right"],
      sizeLimitKb: 256,
    },
    customCollections: [{ prefix: "local", dir: "./app/assets/icons" }],
  },

  // No `runtimeConfig` (ARQ-44): nothing read it, and it copied APP_SECRET
  // and GOOGLE_CLIENT_SECRET from the build's environment into `.output`.
  // The server reads its settings from process.env when it needs them (the
  // NUXT_ prefix of some variables is historical, not runtimeConfig's);
  // DEPLOYMENT.md lists them.

  nitro: {
    // The server's own utils are imported by path, never auto-imported. As
    // auto-imports they all sat in `#imports`, which a module's server
    // runtime imports (@nuxtjs/i18n, for useRuntimeConfig): every util and
    // its packages (pdfmake definitions, MathJax, fontkit, docx, JSZip,
    // linkedom) loaded at boot, and a parameter named like an export (a
    // list's `frame`) drew an import of its module. h3's and Nitro's own
    // auto-imports stay.
    imports: {
      dirs: [
        `!${fileURLToPath(new URL("./server/utils/**/*", import.meta.url))}`,
      ],
    },
    compressPublicAssets: true,
    // The server's project, like the others in `typescript` above.
    typescript: { tsConfig: { compilerOptions: { incremental: true } } },
    // Raleway for the UI, from the files the PDF exports embed (fonts.css).
    publicAssets: [
      {
        baseURL: "/fonts/raleway",
        dir: fileURLToPath(new URL("./server/assets/fonts", import.meta.url)),
        maxAge: 7 * 24 * 60 * 60,
      },
    ],
  },

  // Temml's own stylesheet for the MathML of formulas (M-139): the layout
  // fixes Chromium needs, a font stack of system math fonts and Temml.woff2
  // (10 KB, \mathscr), bundled so the CSP's `font-src 'self'` serves it.
  // Before main.css, so the app's own rules for `math` win.
  css: [
    "~/assets/css/fonts.css",
    "temml/dist/Temml-Local.css",
    "~/assets/css/main.css",
  ],

  routeRules,

  // Nitro registers `middleware: true` handlers with `h3App.use(route, ...)`,
  // which prefix-matches literally: a `/**` suffix never matches and the
  // middleware silently never runs. `/api/auth` is deliberately absent, since
  // the Google OAuth callback is a cross-origin POST.
  serverHandlers: [
    {
      route: "/api/admin",
      middleware: true,
      handler: adminHandler,
    },
    ...[
      "/api/assemblies",
      "/api/exports",
      "/api/uploads",
      "/api/members",
      "/api/calendar-rules",
      "/api/me",
      "/api/drive",
    ].map((route) => ({
      route,
      middleware: true,
      handler: protectedHandler,
    })),
  ],

  i18n: {
    vueI18n: "./i18n.config.ts",
    locales: LOCALE_DEFINITIONS.map(({ code, language, file, name }) => ({
      code,
      language,
      file,
      name,
    })),
    defaultLocale: DEFAULT_LOCALE,
    baseUrl: canonicalSiteUrl,
    strategy: "prefix_except_default",
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: LOCALE_COOKIE_KEY,
      fallbackLocale: "es",
      redirectOn: "root",
    },
  },

  experimental: {
    // Every open page looks for a new deploy once a minute (one small
    // request) and says so (app/plugins/new-version.client.ts); the live
    // stream also looks at once when it reconnects after a restart.
    checkOutdatedBuildInterval: 60_000,
  },

  a11y: {
    enabled: isDev,
    defaultHighlight: false,
    logIssues: true,
  },

  ...(isUmamiConfigured
    ? {
        umami: {
          id: umamiId,
          host: umamiHost ?? undefined,
          autoTrack: true,
          ignoreLocalhost: true,
          enabled: true,
        },
      }
    : {}),
});
