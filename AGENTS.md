# CREUP Assemblies - Agent Instructions

These instructions are the source of truth for agents editing this repository. [`docs/README.md`](docs/README.md) indexes the rest of the documentation. The domain model and the API live in [`docs/design.md`](docs/design.md), [`docs/api.md`](docs/api.md) and [`shared/types/api.ts`](shared/types/api.ts); [`docs/proceso-asambleas.md`](docs/proceso-asambleas.md) records how CREUP assemblies work today.

This file keeps what an agent must know before any change: the non-negotiable rules, the stack, the local defaults, the repository map, the conventions and the checks. The functional specification of each feature (what it does, its rules and the decisions behind them) lives in its own document under `docs/`, listed in [«Domain Rules»](#domain-rules). Those documents are part of the source of truth, with the same precedence as this file over `docs/design.md`, `docs/api.md` and the plans: read the one for the feature you change before changing it. Where a section here is short, it names the document that holds the detail.

## Non-Negotiable Rules

- Follow these instructions before local preference or generic framework advice.
- Write code, identifiers and code comments in English.
- Put every user-visible UI string behind i18n keys, in every locale of `shared/constants/locales.ts`.
- Do not translate document or amendment content; users write that content directly.
- Keep Google authentication mandatory before any app access.
- Background work and persistent state use PostgreSQL, pg-boss or in-memory cache as described here. Local email goes to Mailpit (`docker-compose.yml`).
- Validate all untrusted input with Zod v4 from `zod/v4`. A schema module (`shared/utils/schemas/*`) exports schemas, the types inferred from them and functions over them; every limit or fixed value it uses lives in `shared/constants/` (those of `schemas/x.ts` in `constants/x.ts`, the id patterns in `constants/ids.ts`), never in the schema module, and client code and `shared/types` import them from there: a schema module builds its schemas when it loads, so importing one number from it loads all of zod. On the client only the forms that validate with a schema (`:schema` of `UForm`) import zod, and `app/plugins/00.zod-jitless.client.ts` sets `jitless` (imported from `zod/v4/core`, never `z.config` from `zod/v4`, which would put zod in the entry chunk) before any schema is built: zod probes `new Function` when it builds a `z.object`, and our CSP refuses it.
- Protect every mutation with CSRF and same-origin checks.
- Store document content as structured blocks validated with `blocksSchema`; never store or echo raw HTML. Render it only through `shared/utils/content/render.ts`, which escapes everything. Formulas are the one markup it does not build itself: MathML that Temml makes from their LaTeX source (`shared/utils/content/formula.ts`), untrusted (no `\href`, `\url` or HTML macros, an unknown command shown as source) and checked tag by tag and attribute by attribute against a MathML allowlist (`isSafeMathMl`), else shown as its escaped source. A bare `http`/`https` address typed as text (footnotes and bibliographies imported from DOCX) is drawn as a link (`withAutolinks` in `shared/utils/content/autolink.ts`, called by `renderBlocks` and `renderAnnotated` over the text as it reads now): the sentence's closing `.`, `,`, `;`, `:`, `!`, `?`, `…`, `'` and a closing bracket the address did not open stay outside it, and it never goes inside a stored link, a formula or a formula block, nor over removed text in a diff. It is never stored: blocks, marks, diffs and the exports (PDF, DOCX) keep the text as typed (user's decision of 2026-11-21).
- Store amendments as operations anchored to the document's frozen base version. Never store modified copies of the text.
- Use optimistic locking on shared PUT/PATCH mutations.
- Run the verification checklist before finishing code changes.
- This repository is public. Anything that identifies the production server (user, paths, networks, what else runs there), describes an open security weakness of the platform or of the Intranet, or carries real people's data or real email addresses goes to `docs/private/` (local only, ignored by git and Docker; its `README.md` says what goes there), never to a tracked file or a commit message. Examples and tests use `example` domains. Working reports, audits and one-off plans go to `docs/private/` too.

## Project Overview

Internal platform for CREUP assembly management:

- assemblies and lifecycle state;
- recursive agenda items;
- platform documents and uploaded PDFs;
- amendments, transactional amendments and incorporation history;
- role synchronization from the CREUP intranet;
- async PDF exports with accessibility preferences.

The public website lives in a separate `creup/web` repository. This app may mirror visual identity and selected helpers, but it has its own database, auth scope and deployment model.

## Stack

| Area          | Technology                                                                                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework     | Nuxt 4 + Nitro, as a single-page app (`ssr: false`): Nitro serves the shell and the API                                                                                                                                                                                             |
| UI            | Nuxt UI v4 + Tailwind CSS v4                                                                                                                                                                                                                                                        |
| Auth          | `better-auth` + Google OAuth + Drizzle adapter                                                                                                                                                                                                                                      |
| Database      | PostgreSQL + Drizzle ORM                                                                                                                                                                                                                                                            |
| Jobs          | `pg-boss` v12 on PostgreSQL                                                                                                                                                                                                                                                         |
| Validation    | Zod v4 (`zod/v4`)                                                                                                                                                                                                                                                                   |
| i18n          | `@nuxtjs/i18n`, locales `es` (default and fallback), `en`, `ca`, `eu`, `gl` and `val`, as CREUP's website (`shared/constants/locales.ts`)                                                                                                                                           |
| Accessibility | `@nuxt/a11y`, content font preferences                                                                                                                                                                                                                                              |
| Security      | `nuxt-security`, CSRF double-submit cookie                                                                                                                                                                                                                                          |
| Analytics     | `nuxt-umami`, self-hosted and cookie-free                                                                                                                                                                                                                                           |
| Diffs         | `diff-match-patch`                                                                                                                                                                                                                                                                  |
| PDF           | `pdfmake`, Raleway bundled in `server/assets/fonts` (`Raleway-*.woff` plus its latin-ext cut `RalewayExt-*.woff`, `LiberationSans-*.ttf` for the signs Raleway lacks and `MathJax_Main-*.woff` for those Liberation Sans lacks too, such as ⇒), letterhead in `server/assets/brand` |
| IDs           | `@paralleldrive/cuid2`                                                                                                                                                                                                                                                              |
| Email         | `nodemailer` over SMTP; Mailpit locally, the VPS's docker-mailserver in production                                                                                                                                                                                                  |

## Local Defaults

- App: `http://localhost:3000`
- PostgreSQL: `localhost:5432`
- Adminer: `http://localhost:8080`
- Mailpit: `http://localhost:8225` (SMTP on `localhost:1225`); every email the platform sends locally lands there
- Intranet API base: `NUXT_INTRANET_API_URL` (role sync falls back to `${base}/user/role`; members from `/usuarios/asociados`, `/usuarios/sectoriales` and `/usuarios/cea`). In production only `https:`, or `http:` to a host with no dot such as `http://intranet`; anything else counts as unset (`isIntranetUrlAllowed`)
- Intranet API token: `NUXT_INTRANET_API_TOKEN`, sent as `Authorization: Bearer <token>` on every intranet call when set; never log it. Without it nobody ever loses access
- Role sync env var: `NUXT_ROLE_API_URL`, an optional override of `${base}/user/role`; normally unset. On another origin than the base it never receives the token (`isRoleLookupAuthenticated`)
- The development server uses the production Intranet (`https://intranet.creup.es/api/asambleas/v1`, token in the local `.env` only): sign-in role sync, "Sincronizar", the daily roster sync and the daily access re-check read real data and write it to the local database. In production, the same public URL or `http://intranet/api/asambleas/v1` over the Intranet's Docker network (`DEPLOYMENT.md`).
- Daily roster sync: `NUXT_INTRANET_ROSTER_SYNC` (a switch, on by default; needs `NUXT_INTRANET_API_URL`). The daily access re-check does not depend on it
- Export and upload storage env vars: `EXPORT_STORAGE_DIR`, `UPLOAD_STORAGE_DIR`
- The production compose makes the container's filesystem read-only (`read_only`, every capability dropped, `no-new-privileges`, a pids cap; `docker-compose.production.example.yml`, applied to the VPS's compose by hand, and `scripts/deploy.sh` warns after a deploy whose app runs without it): the app writes only under `EXPORT_STORAGE_DIR` and `UPLOAD_STORAGE_DIR` (the two volumes) and to `/tmp` (a 64 MB tmpfs that counts against the container's memory). Anything new that writes to disk goes to one of them, and a large spill never to `/tmp` (DEPLOYMENT.md, «Endurecimiento del contenedor»)
- Copy in Google Drive: `NUXT_DRIVE_CLIENT_ID`, `NUXT_DRIVE_CLIENT_SECRET`, `NUXT_DRIVE_REFRESH_TOKEN`, `NUXT_DRIVE_SHARED_DRIVE_ID` (`readDriveConfig`), plus `NUXT_DRIVE_SYNC` (a switch, on by default; off pauses it). Environment only, never the database, so a clone of production never writes to Drive; locally they stay empty and tests use a fake `DriveApi`. Never point a development server at the real shared drive
- Email: `NUXT_SMTP_HOST`, `NUXT_SMTP_PORT`, `NUXT_SMTP_SECURE`, `NUXT_SMTP_USER`, `NUXT_SMTP_PASS`, `NUXT_SMTP_FROM_EMAIL`, `NUXT_SMTP_FROM_NAME` (`readSmtpConfig`). Locally they point at Mailpit (`127.0.0.1:1225`). Without a host or a sender nothing is sent: deliveries are skipped as `unconfigured`, never kept to go out later
- The server reads its settings only through `server/utils/core/env.ts` (ARQ-44), each variable on every call with its one rule (blank, spaces, default, how it fails) and the environment as an optional last argument for tests; ESLint refuses `process.env` elsewhere in `server/` (tests and `server/testing/` aside), `pnpm verify` refuses a variable read there that `.env.example` does not name (`pnpm env:check`), and the table of every variable is in DEPLOYMENT.md, «Variables de entorno». Plugins that reach `server/db` carry no `DATABASE_URL` guard: `server/db` throws at boot without it. Never through `runtimeConfig` (removed from `nuxt.config.ts`, ARQ-44: nothing read it, and it copied the secrets of the build's environment into `.output`): the `NUXT_` prefix of some variables is historical. Every switch (`NUXT_SMTP_SECURE`, `NUXT_DRIVE_SYNC`, `NUXT_INTRANET_ROSTER_SYNC`) goes through `readSwitch` with its own default: true/1/yes/on, false/0/no/off, any case, trimmed; blank or another word gives the default (`NITRO_SHUTDOWN_DISABLED` is Nitro's, left as Nitro reads it). `TZ` and `DATABASE_URL` are read trimmed by one reader each. `server/plugins/00-config.ts`, the first plugin, runs `bootConfigProblems`: with `NODE_ENV=production` and no valid `NUXT_SITE_URL` the server does not start (`siteOrigin` falls back to localhost only outside production), and it warns once of an unknown switch word or a `BETTER_AUTH_*` set. `APP_SECRET` is the one secret (sessions and the email fingerprint of the logs) and `NUXT_SITE_URL` the one origin: the app reads no `BETTER_AUTH_*` (better-auth itself still reads `BETTER_AUTH_SECRETS`, which would replace the session secret, and `BETTER_AUTH_TRUSTED_ORIGINS`). A new variable goes into `.env.example` too

## Repository Map

```text
app/
  assets/icons/     the local icon collection (i-local-*): brands and flags Lucide lacks
  components/       UI components grouped by domain
  composables/      use* composables by domain (the only auto-imported files there), and the pure modules they or several component folders share
  layouts/          the authenticated dashboard shell
  middleware/       global auth redirect
  pages/            Nuxt pages
  utils/            client-side domain utilities
server/
  api/              Nitro endpoints
  db/               Drizzle client and schema, one file per area (the session's tables in headcounts.ts, votes.ts, events.ts and speakers.ts; better-auth's sessions in auth.ts)
  handlers/         per-section guards: adminSection.ts guards /api/admin (adminHandler), protectedSection.ts the other private sections (/api/auth is left out on purpose)
  middleware/       csrfCookie.ts, the one global middleware (the CSRF cookie)
  plugins/          wiring only, the work lives in utils/: the app's jobs (`jobs.ts`: every starter of the one pg-boss instance, in a fixed order, with their `close` hooks: data retention, the Drive sync, exports and packages, image cleanup, daily Intranet jobs, the email summaries, seating images and photo retention, account photos), the email sender (`notifications.ts`), the acta de acuerdos and the packages that follow live changes, the live hub, the JSON ETag, the error funnel and HTTP keep-alive timeouts
  types/            ambient declarations of untyped packages (fontkit)
  testing/          builders shared by server tests (testActor, DOCX fixtures, FakeDrive, labels); never scanned by Nitro
  utils/            imported by path, never auto-imported. domain/ holds the request rules (actor, visibility, events, resolvers…; `amendments.ts` is a barrel over the `amendment*.ts` modules, see "[Amendments](docs/amendments.md)") with no import cycle inside it but that partition's (`rulesImports.test.ts` lists the known cycles of `server/utils`, which only shrink); the feature folders (auth/ with RBAC, live/, export/, seating/, members/, notifications/, drive/) read domain/, which reaches them only through named entry points (live/notify for NOTIFY, live/'s in-memory publishers, export/'s renderers; `eslint.config.mjs` refuses any other live/ module, and any route, plugin or section guard, in domain/; the SSE shape `toLiveEventDto` lives in live/sse.ts); core/ holds what knows no feature (logger, http refusals, cappedRead, uploadPaths, fileValidators, byteRange, jsonEtag, sharp, images, svgRender); content/ is the Word and OMML import (the engine is shared/utils/content/, the PDF conversion export/content.ts, the viewer app/components/content/); errors.ts, optimisticLock.ts and validation.ts stay at the root. The live layer assumes one Nitro process
shared/
  constants/        roles, permissions, domain enums and security constants
  types/            content (blocks, amendment operations) and the API contract
  utils/            amendment engine (content/), schemas, calendar, votes, slug and config helpers
docs/               design, API, integrations and how assemblies run (index: docs/README.md)
docs/private/       local only, ignored: server values, Intranet internals, working reports
i18n/locales/       es.json, en.json, ca.json, eu.json, gl.json and val.json
drizzle/            migrations, seed and one-off recalculations (typed by tsconfig.scripts.json)
scripts/            verify, deploy, rollback, clone-prod-db, build-ops and the i18n checks
.github/workflows/  CI: pnpm verify and pnpm test:db on pull requests and pushes to main
server/assets/      server-bundled fonts/assets
```

Where client code goes (ARQ-6). Nuxt makes global only the exports of the `use*.ts` modules under `app/composables/` (`imports.dirs: ["composables/**/use*.ts"]`, since 2026-12-17; with them the helpers, keys and types a composable exports beside itself, such as `readFetch` in `fetch/useReadFetch.ts` or `provideCurrentAssembly`) and the `.ts` files at the root of `app/utils/`. Those and Nuxt's and Vue's APIs may be used as globals; every other module of `composables/` (`sessionModel.ts`, `workspace.ts`, `transactional.ts`, the `-*.ts`…) is not global and is imported by path, so a reader (and Vitest, which does not auto-import) sees where it comes from. A pure module used by one component folder is a `-*.ts` in that folder (a `.ts` without the dash there would be registered as a component); used by composables or by several folders, it goes in `app/composables/<domain>/` (new ones still as `-*.ts`, the mark of a private module). Layers point one way, `components → composables → utils`: a composable or a util never imports a component's `-*.ts`, save a `.vue` dialog for `useOverlay` and an `import type` (`seating/-model.ts`, `-placing.ts`, `review/-queue.ts` and the control sheet's `-model`, `-filters`, `-readers`, `-export` and `-return` moved to `app/composables/` on 2026-12-16, each old path a transitional re-export; still inverted: `live-view/-model.ts` and `-attendance.ts`, read by the projection's and the control sheet's composables, to move when touched, leaving a re-export behind). The server imports all its own code by path; only Nitro's and h3's helpers are taken as globals.

A screen's controller (ARQ-13): the page resolves the route and composes; what is reactive lives in `useXxx` composables of `app/composables/<feature>/`, the pure rules in tested `-*.ts`. `provide`/`inject` only when several children read the controller, through one pair: `provideX(...)` provides and returns, `useX()` throws outside the provider, `useOptionalX()` returns null, and the key is never injected by hand (`provideAgendaTree`/`useAgendaTree`, `requireCurrentAssembly`). The console is split (ARQ-13): `useSessionConsole.ts` composes the `useConsole*` pieces of `app/composables/session/` (reads, room, progress, queue, focus, local updates, outcomes, votes, amendment records, live state, live updates), keeps every console dialog's open state, and the page calls `provideSessionConsole(param)`; the components read `useSessionConsole()`.
The control sheet (`app/composables/control-sheet/useControlSheet*.ts`), the projection (`projection/useProjection*.ts`), Sala (`seating/useSeating*.ts`) and Usuarios (`admin/useAdmin*.ts`) work the same way: each page keeps its reads around its top-level `await`s (a Nuxt composable called after an `await` inside a composable loses the instance) and calls one composable per block in the order the blocks register their watchers, hooks and live handler; state several blocks share lives in the page or in a state-only composable (`useSeatingSelection`), and their pure rules, constants and shared types in a `-*.ts` beside them (`control-sheet/-sheetView.ts`, `admin/-users.ts`).

## Language, i18n And Accessibility

- UI text must use `t('key.path')` or another existing i18n-aware API.
- The long rules of this section are summarised here; each links its full text in [`docs/ui-and-accessibility.md`](docs/ui-and-accessibility.md).
- One term per concept (ARQ-38): [docs/glosario.md](./docs/glosario.md) gives, for each, the code's term, the API's, the stored value (frozen: never renamed) and the text in es and en. A new name takes the code's term; a new payload value takes the stored one.
- An i18n key appears in the code whole, as a literal, or as a literal prefix up to a dot followed by `${value}` (``t(`ns.group.${value}`)``); a key kept in a map is written whole in that map (ARQ-37). Never `+`, nor a suffix or a piece glued to a variable (`` `${key}Anonymous` ``): a key nobody can find cannot be told dead. A helper that picks between keys takes them whole (`voteTextKey(method, key, secretKey)`, `positionRecorderKey(position, keys)` with `APPROVED_BY_RECORDER_KEYS`/`ANSWERS_BY_RECORDER_KEYS` in `app/utils/format.ts`, `officeSubjectKey`'s map). `pnpm i18n:unused` (`scripts/check-i18n-unused.ts`, in `pnpm verify`) lists the keys of `es.json` no code reaches by those rules (a key written whole, a literal prefix with a dot before `${`, a dotted namespace written whole, `export.pdf.` for `createTranslator`, a linked `@:key`) and fails on any; delete them in all six locales. A text repeated everywhere lives in `common.*`.
- Add keys to every locale file: `es.json` (the source), `en.json`, `ca.json`, `eu.json`, `gl.json` and `val.json` (Valencian, AVL forms). The language list lives only in `LOCALE_DEFINITIONS` (`shared/constants/locales.ts`); never write a list of codes or `=== "en"` by hand. Official text (the acta de acuerdos, the approval line, signed PDFs) stays Spanish whatever the language, and its roots carry `lang` from `CONTENT_LANG`. The register, the names of the association's bodies in each language and Nuxt UI's locale: [Locales and official text](docs/ui-and-accessibility.md#locales-and-official-text).
- The projection is always in Spanish, the room's and the official language, whoever opens it (ACC-7): its page exists only in the default locale (`definePageMeta({ i18n: { locales: ["es"] } })`, a literal that `-projectionLocale.test.ts` holds to `DEFAULT_LOCALE`). Every link uses `projectionPath()` as is, never `localePath`. A prefixed `/xx/proyeccion/**` redirects to it (nuxt.config routeRules, from `LOCALE_DEFINITIONS`), and opening it changes neither the browser's language cookie (`plugins/projection-locale.client.ts`) nor the account's language (`account-locale.client.ts` skips it).
- A link without a language prefix opens in the language the person chose (SEG-13): `plugins/locale-cookie.client.ts` notes the `user-locale` cookie before @nuxtjs/i18n rewrites it to the path's, and `middleware/00.locale-cookie.global.ts` (before `auth.global.ts`, so the login page follows) sends the first navigation of the page load to the prefixed path when the cookie holds another language (`cookieLocaleRedirect` in `middleware/-session.ts`: never «/», which i18n's `redirectOn: "root"` sends, nor the projection). `redirectOn` stays `root`: the browser's language alone never moves anyone. The login page's tab names the app itself (no layout, so no `titleTemplate`; E-005).
- Run `pnpm i18n:check`, `pnpm i18n:audit-identical` and `pnpm i18n:unused` after adding or removing text.
- Admin pages, toasts, aria labels, button labels, validation copy, badges and error states count as UI.
- A vote method and a majority have one name wherever the Mesa reads them (ARQ-7): «Por asentimiento» (as `session.enums.approvalMethod.assent`), «Mano alzada», «Voto secreto», «Votación registrada», «Portal de votación»; «Mayoría simple», «Mayoría absoluta», «Mayoría de dos tercios». The console's dialogs and the control sheet read `session.enums.voteMethod` and `session.enums.majority`; `amendment.vote.methods` and `amendment.vote.majorities` (the amendment's summary) carry the same text in every locale, so change both together.
- Visible text should not use long dashes or legacy assembly labels such as `Nº 80`; use shared formatters such as `80.ª AGO`.
- An assembly's short name follows the language («80.ª AGO», «80th AGO»…; the acronym never changes): screens name it with `useAssemblyLabel()`, exports with `formatAssemblyOrdinal(assembly, locale)`, and the DTOs' Spanish `label` is never shown on screen. Detail: [Assembly names](docs/ui-and-accessibility.md#assembly-names).
- Content accessibility preferences apply only to document/amendment content, not UI chrome:
  - Raleway;
  - Atkinson Hyperlegible;
  - OpenDyslexic;
  - text alignment (user's decision of 2026-11-23): justified by default, or aligned to the left. On screen `.rich-text` is justified with `hyphens: auto` (headings, table cells, formulas and `cx-align-*` blocks set their own) unless `<html>` carries `content-ragged`; the PDFs follow it through `justified` in every export request (`ExportButton`, `usePackageDownload`), true when absent.
- Never put body text in a status colour (`success`, `info`, `warning`, `error`) on a tint of that colour. Status boxes keep their text neutral (`text-default`, `text-highlighted`) and use the colour only on the icon, the border or the ring; secondary text on a tint is `text-toned`. Detail: [Status colours](docs/ui-and-accessibility.md#status-colours).
- The colour of a status comes from one module, `app/utils/statusColors.ts`, and the classes that paint it from `app/utils/statusTone.ts`: a view never declares its own map for those statuses, and new code never writes a raw `--ui-color-<status>-N` in a component. Detail: [Status colours](docs/ui-and-accessibility.md#status-colours).
- The theme in `app/app.config.ts` sets rules components never undo through `:ui` or `class`: a solid focus ring in the component's colour, text fields at 16px below md (or iOS Safari zooms), and menus that never run off the screen. A dialog opened from a menu item gives the focus back with `useMenuDialogFocus`, a dialog whose opener is gone hands it on through `focusOnClose`, and the console moves the focus after a decision only when the decision lost it (`decisionFocus.ts`). Detail: [Theme, focus and menus](docs/ui-and-accessibility.md#theme-focus-and-menus).
- Badges that inform (a status, a member's acronym, a count) are 12px, `md`. A member's acronym opens its card on hover, on a tap and on keyboard focus, and screen readers hear its denomination (`memberSpokenName`). Detail: [Badges](docs/ui-and-accessibility.md#badges).
- A row or card that opens one thing responds in its whole area, never only on its title (`AgendaDocumentRow`, `TrackingDocumentRow`, the overview's agenda rows): the row is `relative` with `hover:bg-elevated/50`, its one link stretches over it (`after:absolute after:inset-0`) and keeps the focus ring on its text, so the row stays one tab stop with the link's name. The row's own controls and what explains itself on hover (a member badge, a tooltip, a `title`) sit above the link (`relative z-[1]`); a strip of badges is `pointer-events-none` and gives the pointer back only to those (`[&>:is(a,button,[title])]:pointer-events-auto`, or `pointer-events-auto` on the child), so a click in its gaps or on a plain badge opens the row.
- Raleway, the UI font, is self-hosted with its `ascent-override`/`descent-override` pinned; never move it back to a provider of `@nuxt/fonts`. Align an icon with its text with `flex items-center`, never with margin nudges, and put a number that ticks through `CommonTabularDigits` (Raleway has no tabular figures). Detail: [UI font and icons](docs/ui-and-accessibility.md#ui-font-and-icons).
- Diff UI must support color mode and marks mode. Render diffs, provenance and plain text through the shared engine (`shared/utils/content/render.ts`) and `app/components/content/*`, never with component-level diff logic. Rendered text never widens its column, and such overflow is never hidden with `overflow-x: hidden` on a root. Colours, list numbers, gaps, global replacements and the projection: [Diffs and rendered text](docs/ui-and-accessibility.md#diffs-and-rendered-text).
- Where an amendment acts («3. Devolución · párrafo 2») is written only by `useBlockLabels` (`app/composables/document/useBlockLabels.ts`) over `blockLabels` and `blockLabelText` (`shared/utils/content/locations.ts`); never format the place in a component. An assembly ending on or after `BLOCK_LABELS_BY_KIND_FROM` (2026-12-13) labels by kind (MOT-10): «apartado k)» or «apartado 2.b)» for an ordered list item or a bullet inside one, «tabla · fila N» for a cell («tabla 2 · fila N» when the heading has several tables), no number for an image, and «párrafo N» counting only the other blocks. An earlier one (the closed 80.ª AGO) keeps «párrafo N» counting every block. Labels are screen-only: no export, PDF or email uses them.
- `ContentView`'s root `.cx-view` is a named size container (`container: cx-view / inline-size`, `main.css`): the step down of the content's first two heading levels on a phone (`width < 40rem`) also applies in a narrow column on a wide screen (`@container cx-view (width < 36rem)`, E-048). A new parent of a `ContentView` must therefore never be shrink-to-fit (`inline-flex`, `w-fit`, a flex row item without a basis), or the view collapses to zero width.
- Content headings are styled once per block level, never by tag (ARQ-34): `render.ts` writes `data-cx-level` (1-4) on its h2-h5 and on the excerpts' `p.cx-heading`, and the editor on its h1-h4 (`HeadingLevelExtension`); the bar, the box, the colours and the sizes are the `:is(.rich-text, .content-editor) [data-cx-level="N"]` rules of `main.css`, outside any layer, sized in em of the text. A view that reads larger sets `--cx-text-size` and `--cx-leading` (and `--cx-heading-N-size` for a flatter scale) on its own container, never `:deep(.rich-text …)` for sizes; the spacing between blocks is still the view's own. The PDF (`CONTENT_STYLES`) and Word (`docxWriter.ts`) keep their own styles.
- Text read in full keeps the editor's measure (E-040, user's decision of 2026-12-08): the agenda item reader, the document page (outside «Original y resultado») and the consolidated text put `reading-measure` on the box of their text, and main.css works out `--content-measure: 70ch` on `.rich-text` inside it (the content's font, so it follows the reader's preference). Each block keeps that width from the text's start, as in the editor, and a table of six columns or more takes the whole box. Never on `.rich-text` alone, nor in the projection, the live view or the console.
- Single-letter shortcuts (no modifier) can be turned off per browser (WCAG 2.1.4): every handler reads `useSingleKeyShortcuts().enabled` and does nothing when it is false. Detail: [Keyboard shortcuts](docs/ui-and-accessibility.md#keyboard-shortcuts).
- Relative dates go through `formatRelative` (`app/utils/format.ts`), and a countdown is never a live region. Detail: [Dates and time zone](docs/ui-and-accessibility.md#dates-and-time-zone).
- The assemblies' time zone is `ASSEMBLY_TIME_ZONE` (`shared/utils/calendar.ts`), never the literal "Europe/Madrid" in code. Dates are formatted with `app/utils/format.ts` in the app and `shared/utils/dates.ts` on the server, never with a loose `Intl.DateTimeFormat`, and every Intl formatter takes `intlLocale(locale.value)`. Detail: [Dates and time zone](docs/ui-and-accessibility.md#dates-and-time-zone).
- A wide table in a dashboard panel takes `max-lg:shrink-0` (below lg the panel scrolls) and from lg scrolls in its own box under a sticky, opaque header. Pinned columns, phones and hand-made tables: [Wide tables](docs/ui-and-accessibility.md#wide-tables).
- Every `USelectMenu` takes an `aria-label` (normally `selectMenuLabel(field, items, value, placeholder)`, so it reads the field and the value chosen) and, when it searches, `:search-input="labelledSearch(...)"` (`app/utils/selectMenu.ts`): reka-ui names its trigger «Show popup», in English, which hides the field's label and the value chosen (E-090).
- A result a toast already says is not also written to an `sr-only` live region (a screen reader would read it twice): Nuxt UI's toasts are announced. A live region carries only what no toast says, such as a sync in progress, an upload under way or a discard; a step that ends with a toast empties the region that carried its progress (the signing panel's `done`). `app/components/-liveRegions.test.ts` refuses a key both toasted and written, in one file, to any ref an `aria-live` element renders (`announcement`, `statusText`, `actionStatus`...).
- Reduced motion has one rule (ARQ-36): the global `prefers-reduced-motion` block of `main.css` cuts every CSS transition and animation, so `motion-safe:`/`motion-reduce:` are only for changing the design (dropping a slide, stopping a loop), never to remove a transition. A scroll by script takes `behavior: motionScrollBehavior()` (`app/utils/motion.ts`, with `prefersReducedMotion()`), never a literal `"smooth"`, which wins over the CSS rule; `motion.test.ts` refuses one, and any script that reads the media query itself.
- An inline confirmation is a `role="group"` named by its question, a form that opens in place takes the focus and gives it back, a `UForm` that validates takes `@error="focusFirstFormError"`, and a link or button that opens a new tab says so in its accessible name. Detail: [Inline confirmations and forms](docs/ui-and-accessibility.md#inline-confirmations-and-forms).
- ContentView's margin of markers, when they are buttons, is one Tab stop: a vertical `role="toolbar"` («Enmiendas por párrafo») with a roving `tabindex`, the arrows, Home and End (E-050), its markers in the order of the text (`markersInTextOrder`, `-markers.ts`) and named after their place with `markerName` («3. Devolución · párrafo 2: 2 enmiendas…», ACC-ENM-14; the document page passes `blockReference`). In an interactive provenance view a fragment stays text and its code after it (`.cx-ref`) is the button, «De la enmienda 12» (ACC-ENM-13); a fragment without a code is still the button itself. The live view says once, in its polite line, the outcome the amendment in debate reached without a vote (`liveDebatedOutcome`, ACC-ENM-10), the Mesa's notice and a recess (ACC-6).

## Authentication And Role Sync

The full rules (the auth middleware, access revocation and restoring, session renewal, the Intranet lookup, avatars and photos, the login card, the role assignment table and the handover) are in [`docs/auth-and-roles.md`](docs/auth-and-roles.md). What every change keeps:

- First interaction is Google authentication.
- Unauthenticated users go to `/login` (`app/middleware/auth.global.ts`).
- All authenticated Google users may sign in (there is no allowlist), except an account deleted in the Intranet, whose access is revoked (`accessRevokedAt`).
- A revoked account gets access back only at a sign-in whose authenticated lookup returns it (`user.access_restored`, then normal role sync). Never restore it by hand: the Intranet is the source of truth. Its role never changes by hand (409 `admin.users.errors.targetRevoked`), and an Admin without access does not count as the last Admin.
- `getAuthUserWithRole` reads `access_revoked_at` on every request and answers 401 for an account without access, so better-auth's 5-minute session cookie cache never keeps a revoked account in. Never add `accessRevokedAt` to `AuthUserWithRole`.
- Always update `externalRole`, `externalName`, `externalInitials`, `university`, `universityAcronym` and `lastRoleSyncAt` when the lookup succeeds, and `intranetId` when the answer carries an `id`. A failed lookup writes nothing, `lastRoleSyncAt` included.
- If the Intranet lookup fails, log a warning and do not block sign-in. A database error in the access check refuses it (`sign_in_unavailable`) rather than let a deleted account in. Logs carry `accountRef` (`emailFingerprint`), never the email.
- An account is its Google `sub`, never its address: `validateGoogleIdentity` (`server/utils/auth/googleIdentity.ts`) refuses an address that belongs to a user of another Google account (`identity_conflict`), and Usuarios settles it. Never turn off that check while `overrideUserInfoOnSignIn` is on.
- Whatever closes every session of an account also sets `users.sessions_valid_from`: `getAuthUserWithRole` answers 401 to an older session, which the cookie cache would keep. Like `accessRevokedAt`, it never goes in `AuthUserWithRole`.
- `INITIAL_ADMIN_EMAIL` receives `Admin` on first sign-in.
- Photos are stored here, never loaded from Google: no DTO sends the Google URL in `users.image`.
- The role each sign-in gives follows the table in [`docs/auth-and-roles.md`](docs/auth-and-roles.md#role-assignment-rules); its pure rules (`resolveTargetRole`, `keepsHandRole`, the synced and raised-only roles) live in `shared/utils/roleSyncRules.ts`. The Mesa's roles and the permissions given to an account alone never expire, by design: the accounts are institutional (SEG-9).

## RBAC

System roles:

- `Admin`
- `Secretaría`
- `Presidencia`
- `Moderador`
- `CEA`
- `Asociado`
- `Sectorial`
- `CAS`: the Coordinación del CAS (Comité de Asuntos Sectoriales). In the Intranet a CEA account, the responsible of the committee whose acronym is `CAS` in its committee management; the role lookup answers `CAS` for it, and here it presents for the member `CAS` (kind `other`, from `/usuarios/cas`), never as an office of the CEA. The Secretaría del CAS is of type `Otros` there: it gets `Invitado` here by hand.
- `CAI` and `CdG`: the members of the Comité de Asuntos Internacionales and the Comité de Garantías (intranet types `CAI` and `CdG`; the Coordinación del CAI is a CEA office). They read like `Invitado`, and the Mesa marks them at the headcounts as guests (`HEADCOUNT_GUEST_ROLES`).
- `Invitado`: given here by hand by whoever manages roles, never by role sync. It reads like `Otro`, and the Mesa marks its accounts at the headcounts, as guests without a vote.
- `Otro`: every other account (any other intranet type, or none). It reads what is published and appears nowhere else.

`isReadOnlyRole` (`shared/constants/roles.ts`) is true for both, and for `CAI` and `CdG`. Audit rows written before the rename that say `Invitado` meant today's `Otro`.

`Admin` bypasses all permission checks through the RBAC helper. Do not reimplement ad hoc admin bypasses. `Admin`, `Secretaría`, `Presidencia` and `Moderador` are `PROTECTED_ROLES`: role sync never changes them. The association's Secretaría and Presidencia hold every permission, users and roles included; the Mesa (Vocalía and Presidencia de la Mesa) uses `Moderador`. Only an Admin gives or takes the `Admin` role or touches its permissions. Only an Admin changes the access of Secretaría and Presidencia: giving or taking either role, what either grants, and the grants of an account holding either (`touchesLeadershipRole`), so neither changes the other's.

Default permissions:

| Role        | Permissions                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| Admin       | All, via bypass                                                                                                         |
| Secretaría  | All the keys below, `user:manage_roles` and `role:manage_permissions` included (`pnpm db:seed` adds missing grants)     |
| Presidencia | Same as `Secretaría`                                                                                                    |
| CEA         | `document:create`, `amendment:create`, `control_sheet:view`, `control_sheet:edit`, `seating:view`, `seating:edit`       |
| Asociado    | `document:create`, `amendment:create`                                                                                   |
| Sectorial   | `document:create`, `amendment:create` (never an internal motion: see [Documents](docs/documents.md))                    |
| CAS         | `document:create`, `amendment:create` (never an internal motion: see [Documents](docs/documents.md))                    |
| Moderador   | `session:moderate`, `document:correct_form`, `control_sheet:view`, `control_sheet:edit`, `seating:view`, `seating:edit` |
| Invitado    | none                                                                                                                    |
| CAI         | none                                                                                                                    |
| CdG         | none                                                                                                                    |
| Otro        | none                                                                                                                    |

Per-user permissions: whoever holds `user:manage_roles` can grant single permissions to one user on top of their role (`user_permissions`, `PUT /api/admin/users/[id]/permissions`). A user's permissions are the union of both; never subtract role permissions per user. Read them only through `getEffectivePermissions` (`server/utils/auth/rbac.ts`), which `requireActor` and `loadActorForUser` (`server/utils/domain/actor.ts`) use; `requireAnyPermission`, `requireAdmin`, `GET /api/me` and the export worker read them from there.

Permission keys:

```text
user:manage_roles
role:manage_permissions
assembly:create
assembly:manage
document:create
document:manage
document:correct_form
amendment:create
amendment:manage
amendment:review
assembly:vote_result
session:moderate
session:record_speakers
control_sheet:view
control_sheet:edit
seating:view
seating:edit
member:manage
stats:view
notification:manage
```

Keys that hold another are declared once, in `PERMISSION_IMPLIED_BY` (`shared/constants/permissions.ts`): `amendment:manage` holds `amendment:review` (it opens nothing more), `control_sheet:edit` holds `control_sheet:view` and `seating:edit` holds `seating:view`. Rules check such a key through `holdsPermission(can, key)` (or the `canX` predicate that does), never with an OR of their own. It is for checks only: `getEffectivePermissions`, `/api/me` and the grant rules (`adminGrantViolation`) keep the keys as granted. On the client `useMe().can` applies it; the grant locks of the admin panel read `useMe().granted`, the keys as granted, as the server does. Who reads the control sheet is `CONTROL_SHEET_READER_KEYS` (`readsControlSheet`), on the server and the client.

A permission rule that depends only on keys (who moderates, records results, notes speakers, reads the room, validates documents or amendments, enters «Validación», sees draft assemblies, reads the control sheet) belongs in `shared/utils/permissionRules.ts` and takes a `can: PermissionCheck`: the server passes `actor.can`, the client `useMe().can`. The server predicates (`canModerate`, `canRecordResults`, `canNoteSpeakers`, `canViewSeating`, `canReviewAmendments`, `canUseReviewQueue`, `canSeeDraftAssemblies`, the draft rule of `canSeeAssembly`) delegate to it, and the assembly layout, «Validación» and «Sala» read it from there; new code never writes a second copy in a page or a predicate. Copies still to move onto it: the pages `hoja-de-control.vue`, `directo.vue` and `asambleas/index.vue`. `dto.can.*` stays for what depends on the object (status, authorship, presenters).

Two layers, one caller. Domain endpoints use `requireActor` (or `requireViewer`, `server/utils/domain/roomView.ts`) and its helpers from `server/utils/domain/actor.ts`; `/api/admin/**` uses `requireAnyPermission` or `requireAdmin` from `server/utils/auth/rbac.ts`, which read the same request `Actor` and hand it over as `caller.actor` (never call `requireActor` again after them). From `rbac.ts` use also `getEffectivePermissions` and `getAuthUserWithRole`. An `Actor` is built only by `buildActor` (`server/utils/domain/actor.ts`), the one definition of `isAdmin` and `can`: `requireActor`, `loadActorForUser` (an account rebuilt outside a request: the export worker, the notification sender), the exports' `publicExportActor` and the projection's `roomViewer`; `memberKind` and `impersonation` are required (`null` when there is none).
Tests build theirs with `testActor` (`server/testing/actor.ts`, on `buildActor`), so the Admin passes every `can` there too; a new test never writes an `Actor` literal, and the suites that still write one (some mock `domain/actor.ts` whole) move to it when touched. No handler checks a permission key with its own 403: the key is checked with `requireCan(actor, KEY)` or a named guard (`requireRecordManager`, `requireControlSheetReader`, `requireSeatingEditor`, `requireReviewQueue`, `requireExportReader`, `refuseRoomView` and the like). The admin grant refusals, which depend on the target (`adminGrantViolation` with `ADMIN_GRANT_MESSAGES`, the leadership roles, the `Admin` role), stay in their `/api/admin/**` handlers.

## Domain Rules

Full model: [`docs/design.md`](docs/design.md). Endpoints and business rules: [`docs/api.md`](docs/api.md).

Each feature's rules, with the decisions behind them, are in its own document. Read it before changing the feature, and write a new rule of one feature there, next to the rules it touches; the decision that explains a rule («user's decision of …») stays beside it. Only a rule that holds across features goes in this file.

- Members ([`docs/members.md`](docs/members.md)): who presents, the roster sync from the Intranet, the order of every list of members, account links, who sees the executive offices and how answers redact them.
- Assemblies and agenda ([`docs/assemblies-and-agenda.md`](docs/assemblies-and-agenda.md)): the assembly's status and what each allows, the calendar milestones, per-assembly settings, slugs, the agenda tree, automatic sub-items and agenda numbers.
- Documents ([`docs/documents.md`](docs/documents.md)): formulas, formats, kinds and their defaults, presenters, drafts and publication, uploads and how a PDF is shown, references, the record form, creation and removal, the acta de acuerdos, deadlines and validation.
- Amendments ([`docs/amendments.md`](docs/amendments.md)): operations, status, numbering, validation and admission, late amendments, withdrawal, the main presenter's answers, transactionals, formal amendments, the workspace, overlaps, debate order and lapsing.
- Live session ([`docs/live-and-session.md`](docs/live-and-session.md)): headcounts, quorum and majorities, votes and ballots, the recess, projection control, blocs, registered votes, elections, corrections of form, conciliation, the final vote, alternatives, speaking turns, session progress, the projection and live updates (the hub and SSE).
- Control sheet ([`docs/control-sheet.md`](docs/control-sheet.md)): the Mesa's sheet: its tabs, the Excel, what it notes, the presenter's answer, «Mis notas», item votes, filters, events, the row panel and coming back to it ([`docs/control-sheet-plan.md`](docs/control-sheet-plan.md) is its design record).
- Seating ([`docs/seating.md`](docs/seating.md)): the room plan, attendees' personal data, lock order, the Intranet sync, images and photo retention, events and the page ([`docs/seating-plan.md`](docs/seating-plan.md) is its design record).
- Reading and notes ([`docs/reading-and-notes.md`](docs/reading-and-notes.md)): read marks, statistics and who is online, private notes on documents, amendments and the control sheet.
- Notifications ([`docs/notifications.md`](docs/notifications.md)): email notices (settings, outbox, composition, language, template) and the in-app «Avisos».
- Copy in Google Drive ([`docs/drive.md`](docs/drive.md)): what is copied, the sync and when it runs, missing pieces, back to draft, its tables and the assembly's own folder.
- Data retention ([`docs/data-retention.md`](docs/data-retention.md)): the daily `data-retention` and `document-images-cleanup` jobs.
- Sign-in and roles: [`docs/auth-and-roles.md`](docs/auth-and-roles.md), the detail of «Authentication And Role Sync».
- PDF export ([`docs/pdf-export.md`](docs/pdf-export.md)): the export flow, fonts, page breaks, alignment, the approval line, Word import, the documentation package, page numbers and CREUP's template.
- UI and accessibility ([`docs/ui-and-accessibility.md`](docs/ui-and-accessibility.md)): the detail of the long rules of «Language, i18n And Accessibility» and of the shell helpers.
- Performance ([`docs/performance.md`](docs/performance.md)): boot memory and the client bundle (the detail of «Dependencies»).

Rules that hold across features, each detailed in the document named:

- Members ([`docs/members.md`](docs/members.md)):
  - `members.email` never reaches a client, an audit row (`memberAuditState`) or a log.
  - Every list of members follows one order, `orderMembers` (`shared/utils/memberOrder.ts`); the headcount is the one exception.
  - Who sees the executive offices is one predicate, `canSeeExecutiveMembers` (`server/utils/domain/visibility.ts`), and every answer that carries a member goes through the redaction helpers there (`redactMember`, `redactMembers`…). Everyone else gets from the server one generic presenter, `GENERIC_EXECUTIVE_MEMBER`, instead of any office; never hide an office on screen instead.
  - Amendments whose main author is an office are coded `CEA1`, `CEA2`... for everyone (`amendmentCodePrefix`): a code never names the office.
- Assemblies and agenda ([`docs/assemblies-and-agenda.md`](docs/assemblies-and-agenda.md)):
  - Status: `draft -> convened -> in_session -> closed` (see `ASSEMBLY_STATUS_TRANSITIONS`).
  - Nothing is projected or recorded in the room until the Mesa opens the session (`assertSessionOpen` in `server/utils/domain/sessionOpen.ts`). The console mirrors it through `useSessionConsole().inSession` and `requireInSession`; never a check per component of the status.
  - Only a public document is debated (UXS-8).
  - Calendar rules are data, edited at `/admin/calendario`; never hardcode a regulatory deadline.
  - A closed assembly is read-only for everyone but an Admin (owner's decision of 2026-12-16): every non-GET route under `/api/assemblies/[assembly]` calls `assertAssemblyWritable` (`server/utils/domain/closedAssembly.ts`) after its loader and its own permission check, unless `server/closedAssemblyRoutes.test.ts` lists it as still allowed once closed or as refused by its server function already; that test fails a route that is neither. The UI never offers what the lock refuses: the rule is `assemblyWritable` (`shared/utils/closedAssembly.ts`), the DTOs report it (`AssemblyCapabilities.write`, and the locked flags of the document, amendment, revision and seating capabilities through `lockWrites`), and a control gated by a permission alone also reads `useAssemblyWritable()`; never a check of `status === "closed"` of its own for a locked write.
  - Every transaction that writes agenda rows takes `lockAssembly` first (`server/utils/domain/agendaWrites.ts`). Lock order: assembly, then documents.
  - Agenda numbers ("17.1") are never stored, and everyone reads the same number for the same item; `numberAgendaItems` is the only numbering, never a number by position anywhere else.
- Documents ([`docs/documents.md`](docs/documents.md)):
  - Documents are created only through `createDocuments` (`server/utils/domain/documentCreate.ts`) and removed only through `removeDocument` (`documents.ts`).
  - The presenters edit the working draft. Publishing freezes it as the immutable `base` version, and amendments anchor to that.
  - A document is always presented by someone (422 `presenter_required`), and who may present a kind is a rule of the member, not of the role (`memberMayPresent`).
  - PDF uploads must validate size, MIME and magic bytes, and an upload's size limit has one named export in `shared/constants/uploads.ts`.
  - An uploaded PDF shows its pages drawn by the platform with pdf.js on every screen; never bring back an `<iframe>` for a PDF.
  - An official reference («RES 004/2026») is never given to two documents: `assignReference` counts the retired ones too, and gives back only the document's own (DAT-4).
  - The acta de acuerdos is the one document the platform writes; corrections are data it is built from (`agreement_record_texts`), never edits to its text.
- Amendments ([`docs/amendments.md`](docs/amendments.md)):
  - `server/utils/domain/amendments.ts` is a barrel that re-exports the public API; code outside it imports from it, never from its parts.
  - Operations: `replace`, `insert` and `delete`, anchored to base block ids. Validate them with `validateOps`.
  - Presenting never admits. What everyone reads is `isPublicAmendment` (`server/utils/domain/publicAmendments.ts`), and a query that lists it uses its SQL twin `publicAmendmentWhere`, never a fragment of its own.
  - Who reads the main presenter's answers is decided per document (`canSeePositions`, `positionsArePublic` in `shared/utils/positions.ts`).
  - Every server function that writes a closed status to `amendments` also calls `closeDependents` (`server/utils/domain/amendmentClosing.ts`; `amendmentClosers.test.ts` checks it).
  - Overlaps come from `findOverlaps`, and every state change calls `recordEvent`.
- Live session ([`docs/live-and-session.md`](docs/live-and-session.md)):
  - Quorum is data in each type's calendar rules (`quorum`, read through `quorumRulesOf`). Never hardcode it.
  - One console controls the projection (`server/utils/live/projectionControl.ts`): only the holder moves what is on screen.
  - Never update a consolidated version in place; corrections of form and conciliations write new versions.
  - Speaking turn events carry ids only, never the name.
  - Live updates go through the hub (`server/utils/live/hub.ts`, below in «Shared Helpers To Prefer»); what each event carries and who receives it is in [Live updates](docs/live-and-session.md#live-updates-the-hub-and-sse).
- Control sheet ([`docs/control-sheet.md`](docs/control-sheet.md)):
  - Everyone who sees the assembly opens the sheet; only the holders of `CONTROL_SHEET_READER_KEYS` (`canViewControlSheet`) read what the sheet itself notes.
  - Its rules (when an item is treated, and how its documents' votes come before what is noted by hand) live in `shared/utils/controlSheet.ts`.
  - Every change records an event of entity `control_sheet` whose entityId is the sheet row's own id.
- Seating ([`docs/seating.md`](docs/seating.md)):
  - Names and photos of attendees are personal data: they leave the server only in the seating answers to seating readers, never in an event or audit payload, a log, a live message, a notification or another section's export.
  - Lock order, everywhere: `shareLockAssembly`, then the plan row, then the assignment rows.
  - «Colocar» never drags (WCAG 2.5.7).
- Reading and notes ([`docs/reading-and-notes.md`](docs/reading-and-notes.md)): the hub fetches the read marks once (`provideReadMarks`) and everything under it uses `useReadMarks`; never fetch them per row. Private notes belong to the account that writes them.
- Notifications ([`docs/notifications.md`](docs/notifications.md)):
  - What is notified by email, to whom and how often is data, edited at `/admin/notificaciones` (`notification:manage`).
  - Never send an email from inside a transaction or a request: `recordEvent` puts every event that may notify in `notification_outbox`, and the sender reads it once committed.
  - Logs carry `accountRef` (`emailFingerprint`), never an address.
- Copy in Google Drive ([`docs/drive.md`](docs/drive.md)): what goes is the Spanish documentation package (`DRIVE_PACKAGE`); nothing the package would not publish ever reaches Drive.
- Data retention ([`docs/data-retention.md`](docs/data-retention.md)): `RETENTION_PERIODS` and the table in docs/design.md change together.

## Traceability And Impersonation

Model in [`docs/design.md`](docs/design.md) ("Traceability", "Impersonation"); endpoints in [`docs/api.md`](docs/api.md) ("Activity and impersonation").

- Every mutation calls `recordEvent` or `recordAudit`, directly or through a server function. Never insert into `audit_log` directly: `recordAudit` (`server/utils/domain/audit.ts`) is the only writer. `server/utils/domain/traceability.test.ts` enforces it; an endpoint that writes no state goes in its commented `NON_RECORDING_MUTATIONS` allowlist.
- Identity comes only from `getAuthUserWithRole`, `requireActor` or the RBAC callers on the server and from `useMe` on the client, never from `session.user` or `authClient.useSession`: while an Admin impersonates, the session is still the Admin's.
- Impersonation is Admin-only by the real role through `requireAdmin`, never a permission key. Never as oneself or another Admin, never as an account without access (403 `targetRevoked`), never nested, 60 minutes fixed, with a reason. An open impersonation of an account that loses access ends as `revoked`. The admin section, `/api/members` and `/api/calendar-rules` are read-only while it lasts, and every unsafe request sends `x-acting-user`.
- Events recorded with `actor: null` inside an impersonated request pass `impersonationId` explicitly.
- The Intranet writes with source `intranet` and actor null: `user.access_revoked`, `user.access_restored` and `user.intranet_missing` at sign-in, `user.access_revoked` and `users.access_recheck_blocked` in the daily access re-check, and the daily roster sync's `members.sync` rows and `members.sync_blocked`. A manual roster sync keeps the account that ran it as actor.
- Update events put what changed in `payload.changes`, built with `diffChanges` (`server/utils/domain/changes.ts`) from the stored row against what was written, never from the request body; never content blocks or correction notes. Delete events carry an explicit allowlist that names the entity and its insiders; never spread the row into a payload.
- Read activity only through `server/utils/domain/activity.ts`. A new event type, audit action or payload key goes into `shared/constants/activity.ts` and into `EVENT_PAYLOAD_KEYS` or `AUDIT_PAYLOAD_KEYS` (otherwise non-Admins see nothing of it), with an `activity.actions.<action>` key in both locales and an icon in `ACTIVITY_ACTION_ICONS`. `recordEvent` takes only an `EventType`, so an event not declared there does not compile (MAN-7); the client's lists of live types (`REVIEW_LIVE_TYPES`, `IGNORED_LIVE_TYPES`) are checked against it with `satisfies`. Live-only notices (`poll`, `seating_images_ready`, sent with `notifyLive`) stay outside the catalogue. Linked messages (`@:key`) may reuse existing wording.
- Scripts that write to the database outside Nuxt (seed, one-off loaders) write audit rows with the exact `recordAudit` shape (source `seed` or `import`). The seed may import `audit.ts`, so keep its runtime imports to packages and `../../db/schema`.
- IP addresses and user agents in `audit_log` and `impersonations` are personal data; the daily `data-retention` job clears them 12 months after the row (the row stays; docs/design.md, "Data retention").

## API Rules

Handler order:

1. The caller, before any loader: `requireActor(event)`, or `requireViewer(event)` when the projection may read it as the room (`?view=room`); in `/api/admin/**`, `requireAnyPermission` (or `requireAdmin`), whose `caller.actor` is the request's `Actor`. `server/handlers/assemblyEndpoints.test.ts` and `adminEndpoints.test.ts` fail a handler whose first `await` is anything else.
2. The loader of the route's level, which calls step 1 itself: `resolveAssemblyRoute(event, { viewer? })` (`server/utils/domain/assemblyRoute.ts`) for `/api/assemblies/[assembly]/...`, never `requireActor` plus `resolveAssembly(actor, getRouterParam(event, "assembly"))` by hand; `resolveDocumentRoute` below a document; `loadAmendmentDocumentContext` and `loadAmendmentContext` below an amendment. Use slug resolvers when routes accept slugs; otherwise use `validateCuid` or `validateAuthId`. A resolver answers 404 to a malformed id, as to one the actor may not see; `validateCuid` and `validateAuthId` answer 400. Resolvers and validators read the patterns of `shared/constants/ids.ts` (`ENTITY_ID_PATTERN`, `USER_ID_PATTERN`), the one source of ids: schemas take `entityIdSchema`, `userIdSchema`, `isoInstantSchema` and `updatedAtSchema` from `shared/utils/schemas/primitives.ts`, built on them, and a pattern that embeds an id builds on `ENTITY_ID_SOURCE`, never a copy of the regex.
3. The permission: `requireCan(actor, PERMISSION_KEYS.X)` or the domain's named guard, never a `createError` 403 written in the handler for a key (the admin grant refusals of `/api/admin/**` excepted, see the `/api/admin/**` rule below). A check that refuses before a large body is read stays before the body. A domain function may check its key again (the Mesa's `recordHeadcount`, `updateHeadcount`, `addSpeakingTurn` and `updateSpeakingTurn`, the speaker notes), so another caller cannot skip it, but not as a rule for every domain function: the export worker and the notification sender call some with an actor rebuilt by `loadActorForUser`.
4. Validate the body with `readBodyWith(event, schema)` and the query with `readQueryWith(event, schema)` (`server/utils/core/http.ts`; `parseWith(schema, value)` for a value already read), never `schema.safeParse(await readBody(event))` by hand. A failure answers 400 «Datos no válidos» with `issues` (`{ path, message }`), «Parámetros no válidos» for a query, «Cuerpo de la petición no válido» for a body that is not JSON; `{ message, data }` keeps an endpoint's own text and `messageKey`, `{ empty: {} }` reads a missing body as `{}`. Its schema module checks each body schema against the body type of `shared/types/api.ts` at compile time, `SchemaChecks<[BodyMatches<Body, z.output<typeof bodySchema>>, …]>` (`shared/utils/schemas/checks.ts`, MAN-8): the output is assignable to the type and leaves out none of its keys, so a field added to the type and forgotten in the schema does not compile.
5. Run the work, through the domain function where there is one (the transaction, `recordEvent`, `recordAudit`).
6. Return the DTO: minimal stable JSON.

Rules:

- Refuse with `fail(status, message, data?)` and `notFound(message, data?)` from `server/utils/core/http.ts`, never a private copy (`server/utils/core/http.test.ts` fails a `function fail(` or `function notFound(` in `server/utils/domain`); `httpError` builds the same error to throw later. Their `data` is `FailData`: `reason` must be a code of the catalog (see "Error Pages"), so a typo or a new code outside it fails typecheck; give data that is an `interface` a `type` (an interface has no index signature).
- Unexpected errors of a mutation go through `throwMutationError(scope, error, event)` (`server/utils/errors.ts`): an HTTP error passes as it is, a unique violation answers 409, anything else 500 after logging only `errorSummary` (the error's class, SQLSTATE, constraint and stack frames), never the error itself, whose message and stack carry the query's parameters. What an `/api` handler lets through uncaught gets the same answer and log from `funnelUnhandledError` (500, or the status the thrown value carried, such as an Intranet call's), which `server/plugins/error-funnel.ts` runs in h3's `onError` before Nitro's and Nuxt's error handlers (they would log it whole); a page's error keeps Nuxt's error page. The plugin relies on h3 v1 reading `app.options.onError` on every error: check it on a move to h3 v2 or Nitro 3.
- Use `fail`, not plain errors. A refusal that carries a `reason` goes through `fail` or `httpError`, so its type applies; `createError({ statusCode, message })` stays only for one with no `data` or with only a `messageKey`.
- Optimistic locking (`server/utils/optimisticLock.ts`): `buildOptimisticLockCondition` in the UPDATE's WHERE, or `assertOptimisticLock(sent, stored, message)` on a row locked FOR UPDATE. A missing `updatedAt` is refused as stale (409); a write where it may be missing on purpose says so with `{ optional: true }` (a document's submit and publish, a multipart upload), and its schema marks the field optional. A rule of its own for null compares with `isStale(stored, sent)` and says in a comment what null means there.
- The user reads why a request failed from `data.reason` (or, for the global barriers and error pages, `data.messageKey`), never from `message`: that is a diagnostic for the logs, in Spanish, and the client never shows it. A refusal the user should tell apart carries a `reason` of the catalog.
- Keep handlers small. Extract complex logic to `server/utils/`. A route authorizes, reads its params and body, calls one function and answers; the transaction, the locks, `recordEvent` and `recordAudit` live in `server/utils/` (ARQ-12; opening and closing the session is `changeAssemblyStatus`, `domain/assemblyStatus.ts`). The agenda's items are `domain/agendaItems.ts`, the assembly's own writes `domain/assemblyWrites.ts`, the admin section's on accounts and roles `auth/adminWrites.ts`, the members written by hand `members/writes.ts`. `server/routeTransactions.test.ts` fails any file of `server/api` that opens a transaction.
- Do not expose internal DB fields unless the client needs them.
- A new paged list takes `cursor` and `limit` and answers `{ items, nextCursor }`: keyset on its order and the id, the cursor opaque and refused with 400 when this API did not issue it (the activity lists, `GET /api/admin/users`). Only `GET /api/assemblies` keeps numbered pages (`{ items, total, page, pageSize }`), for its pager.
- `/api/admin/**` opens by permission: users, their roles, member links and grants need `user:manage_roles`; what a role grants needs `role:manage_permissions` (reading roles needs either); the statistics need `stats:view`; the email notifications need `notification:manage`. Each endpoint checks its own with `requireAnyPermission` (or `requireAdmin`) as its first step, never the gate in `server/handlers/adminSection.ts`, which filters by no key (`server/handlers/adminEndpoints.test.ts` fails a handler that skips it), and only an Admin gives or takes the `Admin` role. A non-Admin never raises its own access nor locks itself out: not its own role, its own account's grants or member link, not `user:manage_roles` or `role:manage_permissions` taken away from the role it holds, and no key it does not hold itself (`adminGrantViolation`). The last Admin cannot leave the `Admin` role.
- All mutation endpoints need CSRF header and same-origin protection.
- Client mutations must include `CSRF_HEADER_NAME` from `shared/constants/security.ts`.
- That protection comes from the `serverHandlers` middleware in `nuxt.config.ts`:
  `server/handlers/adminSection.ts` for the admin section, `server/handlers/protectedSection.ts`
  for the authenticated non-admin sections. A new API section needs its own
  entry, or its mutations run unprotected: `server/handlers/apiSections.test.ts`
  fails a top-level folder or file of `server/api` without one (only `auth`,
  `health` and `internal` stay out; every handler of `internal`, called by the
  Intranet, opens with `assertServiceToken`), and a handler behind `protectedSection.ts` outside the
  assemblies whose first `await` is not `requireActor` (the stop of an
  impersonation opens with `getAuthUserWithRole`).
- Middleware routes must be a plain prefix (`/api/assemblies`), never
  `/api/assemblies/**`. Nitro registers them with `h3App.use(route, ...)`, which
  prefix-matches literally, so a `/**` suffix silently never matches and the
  middleware never runs.
- `/api/auth` is deliberately left uncovered: the Google OAuth callback is a
  cross-origin POST.
- The CSRF cookie is issued by `server/middleware/csrfCookie.ts`, which runs on
  every response including the app's shell (the HTML of any page). The app is
  a single-page app (`ssr: false`, user's decision of 2026-12-04): Nitro serves
  that shell and renders nothing else, so keep the shell served by Nitro, never
  a static file the cookie would skip. Until the app mounts, the shell shows
  `app/spa-loading-template.html` (HTML and CSS only, for the CSP) with
  `lang="es"` and its own title, and the first navigation asks for the session
  and `/api/me` in parallel (`auth.global.ts`).

Client mutations go through the shared client, which adds the CSRF header and
`x-acting-user` (`ACTING_USER_HEADER_NAME`, the account the page acts as):

```ts
const api = useApi();
await api.send(url, { method: "POST", body });
```

Every read retries a failed GET once (a network failure, 408, 409, 425, 429,
500, 502, 503 or 504, ofetch's default) after 300-800 ms at random, so a
venue's Wi-Fi blip mends without the room asking again at the same instant
(REC-15, user's decision of 2026-12-09): reads go through `api.get`,
`useReadFetch` / `useLazyReadFetch` (Nuxt's `createUseFetch`, in place of
`useFetch` / `useLazyFetch`) or `readFetch` (in place of a raw `$fetch`), which
share `READ_FETCH_OPTIONS` (`app/composables/fetch/readRetry.ts`, only the
delay, so a write through them is never retried). `send` never retries.
`readRetry.test.ts` refuses a bare `useFetch`, `useLazyFetch` or `$fetch` call.
A refresh after a live event, after the page's own write or after a refused
write never joins a read already on its way (`dedupe: "defer"`), which may have
left before the change (REC-8): it uses `refresh({ dedupe: "cancel" })`,
through the hub's `liveRefresh` (one trailing run per key) when several
subscribers share the key, as `useAssemblyAgenda().refresh` does; a write's
answer put in `data` calls `cancelStaleRead`. The large reads a live batch
replaces (the live state, the document and its amendments on Directo, the
projection and the console) pass the `useAsyncData` handler's `signal` to
`api.get(url, query, { signal })`, so a `cancel` stops the phone's download
(REC-9); the server still finishes the request.
A refresh that still fails keeps the last good data (`keepLastGoodData`) and
says so in the shared toast (`useStaleDataNotice`); the Mesa's console says it
on its connection badge instead, amber until every read recovered, with
«Reintentar» beside it, and «Sin conexión · …» when it happens while polling,
never «Se actualiza periódicamente» then (`showStaleDataInPage`,
`consoleConnectionState`, `isConsoleStale`; SES-10, user's decisions of
2026-12-09).
A read that came back as it was keeps the objects on screen
(`app/utils/keepUnchanged.ts`; VIS-1, VIS-2): `useDocument` keeps the base
and consolidated versions with the same id, `contentHash` and other fields
(only their blocks when just those match), never the working one;
`useDocumentAmendments` keeps each amendment whose JSON is the same, and the
relations and wordings, on a whole read and on `replace`. Never a
fingerprint such as `amendmentHistoryVersion`, which leaves out `can`, the
vote and the review state. Directo and the projection read their own copies
and do not use it yet.
A key that several pages or components share has one definition (ARQ-23): a
`useXFetch()` in its domain's composable with the key and the options, as
`useAgendaFetch` and `useAdminRolesFetch` (`admin-roles`); the caller only
chooses whether to await it. Nuxt warns when two definitions differ in the
handler, never in `server`, `lazy` or `immediate`. The review queue
(`reviewQueueKey`, the hub and «Validación») and `me-work` (home and the
assembly's overview) are still defined twice, with options that differ on
purpose. Every reader of `/api/members` reads through `useMembers(variant)`
(`app/composables/members/useMembers.ts`; `useMemberDirectory` and
`useAmendmentAuthorMembers` are two of them), never its own fetch: one
list per query of `MEMBERS_QUERIES` (`-members.ts`: `active`, `all`,
`amendmentAuthors`, `admin`) under one key, `membersKey(variant)`, so one
read serves every reader on the page (owner's decision of 2026-12-16).
`load()` reads it unless it is there (`{ immediate: false }` for a dialog
or a card); a write that changes the members calls `refreshMembers()`.

A raw `$fetch` with only the CSRF header gets 409 `auth.identityChanged` for any
real Admin. Server section handlers match paths on the full decoded original
URL, never on `event.path` (h3 slices the prefix, and `/api/me` also matches
`/api/members`).

## Error Pages

`app/error.vue` renders only localized copy, keyed off the status code. Never
render `error.message` or `statusMessage`: on a 5xx that is the server-side
exception, and on a 4xx it is untranslated framework or handler text.

Pages that need their own wording pass an i18n key:

```ts
throw createError({
  statusCode: 404,
  data: { messageKey: "assembly.notFound" },
});
```

Every code of `data.reason` is in the
catalog `shared/constants/errorReasons.ts`
(`ERROR_REASONS`: snake_case, prefixed by its domain, with the i18n key that
words it or `null` when the form that causes it words it, importing the code,
or its `messageKey` does: `useApi.test.ts` fails on a `null` code no file of
`app/` names, ERR-1); the codes of the
`reasons[]` list of a 422 (the problems validateOps finds, and
`inconsistent_counts`) are `LISTED_ERROR_REASONS` there; any other refusal
carries one `data.reason`. A new code enters the catalog, and its key all six
locales (`useApi.test.ts` checks them). The client reads a failed request only
through `errorPayload(error)` (`app/composables/api/useApi.ts`: `status`,
`reason`, `reasons`, `messageKey`, `data`, from either nesting) and compares
`reason` with the catalog's constants, never with a literal nor by reading
`error.data` by hand. A change of shape keeps the old one for one release,
so that a page and a server of different releases understand each other.

A failed request is worded by `useApi().notifyError`: `data.messageKey`, the
key of `data.reason`, or the key of the first code of `data.reasons[]`
(`errorKeyCandidates`), before the status. A stale write carries `data.reason: "stale_write"`
(`staleWriteError` / `STALE_WRITE_DATA` in `server/utils/optimisticLock.ts`;
`assertOptimisticLock` adds it) and reads «Alguien ha modificado estos datos»
(`common.errors.conflict`). A 409 without a reason or a key reads the neutral
`common.errors.conflictState`, and a rule with words of its own carries its
reason or key (the closed assembly and the past presentation deadline,
`server/utils/domain/documentRefusals.ts`: a write to a closed assembly
is refused with `assembly_closed`, by `assertAssemblyWritable`
(`closedAssembly.ts`, an Admin excepted) or by the older checks that refuse
an Admin too, `assertAssemblyOpen` (ERR-2) and the document writes' inline
one; the session's writes word it by `assertSessionOpen`'s key, a vote's
annulment and the item votes by `VOTE_MESSAGE_KEYS.closed`). A 409
of a unique value says which:
`assembly_number_taken` (`assemblyNumberTaken`, and a race on
`assemblies_type_number_unique` through `throwAssemblyMutationError`) and
`member_acronym_taken` (`server/utils/members/refusals.ts`), found by the
index's name (`violatedUniqueConstraint` in `server/utils/errors.ts`); the
forms mark the field and stay open (ERR-3). A vote that ends in a tie the
request did not settle is 409 `vote_tie`,
which every vote form reads through `isVoteTie` (`sessionModel.ts`), never
the flag by hand (ERR-4); a roll call refused with `roll_call_mismatch` makes
the console load the headcounts again, and the vote forms drop the ballots
of delegations that no longer vote (`sessionRollCallKept`), so a retry goes
through; one refused with `roll_call_headcount_changed` (a newer count than
the one the roll was pinned to) loads them again too, and the form offers
«Pasar lista con el nuevo». Any new lock-miss 409 uses
`staleWriteError` or passes `STALE_WRITE_DATA` to `fail()`. A request that
settles several things and reports the ones it left out (the bulk assent and
lapse, `BulkOutcomeFailure`) gives each its `status`, `reason` and
`messageKey`, never a text to show: the console words them with
`bulkFailureKey` (`app/composables/session/bulkFailures.ts`), as
`notifyError` words a whole request.

## Shared Helpers To Prefer

- `server/utils/domain/actor.ts`: `requireActor`, `buildActor`, `loadActorForUser`, `requireCan`, `canModerate`, `canManageDocuments` and related checks. Admin passes every check.
- `server/utils/domain/assemblyRoute.ts`: `resolveAssemblyRoute`, the opening of every route at an assembly's level.
- `server/utils/domain/visibility.ts`: who sees assemblies, documents, amendments, positions and the executive offices (`canSeeExecutiveMembers` and the `redact*` helpers); `server/utils/domain/executiveMembers.ts`: the mask of hidden offices and the rule for the members a body names.
- `server/utils/domain/resolvers.ts`: slug and CUID route resolution with 404 on hidden targets.
- A `MemberRef` is built only in `server/utils/members/` (ARQ-47): `toMemberRef`, `toMemberRefOrNull` and `MEMBER_REF_COLUMNS` (relational `columns`) in `dto.ts`, which loads no database module; `MEMBER_REF_SELECT` (a core `select()`, spread or nested; an extension adds its own columns) and the loaders `loadMemberRefs`/`loadMemberRef` in `refs.ts`. On screen a member reads «siglas · nombre» only through `memberLabel` (`app/utils/format.ts`), which drops a name that repeats the acronym.
- `server/utils/domain/events.ts`: `recordEvent` (history plus live notification). The NOTIFY transport itself (`LIVE_CHANNEL`, `notifyLive`, `liveNotice`, the held notices) is `server/utils/live/notify.ts`, which events.ts re-exports.
- `server/utils/domain/audit.ts`: `recordAudit`, the only `audit_log` writer; `server/utils/domain/changes.ts`: `diffChanges`.
- `server/utils/domain/activity.ts` (activity reader), `server/utils/domain/impersonators.ts` (who sees `impersonatedBy`) and `redactDocumentChanges` next to `redactCorrectionNote` in `visibility.ts`.
- `server/utils/auth/impersonation.ts`: start, stop, lazy close and the request guards.
- `app/composables/activity/*`: `useActivityPages`, `useActivityText`, `useActivityOptions`, and the pure `-filters.ts` and `-present.ts`.
- `app/composables/shell/*` and `ShellBreadcrumbs`: the breadcrumb row. Every page with the default layout puts `<ShellBreadcrumbs />` in its panel header, right after the navbar (the assembly hub inside its navbar); the trail comes from the route (`-trail.ts`), and pages never add their own "back" link up the hierarchy. Documents and agenda items name themselves with `useDocumentBreadcrumb` and `useAgendaItemBreadcrumb`. Detail, with the page heights: [Breadcrumbs and page heights](docs/ui-and-accessibility.md#breadcrumbs-and-page-heights).
- A new deploy while a page is open (user's decision of 2026-11-19): Nuxt compares its build id with `/_nuxt/builds/latest.json` every minute (`experimental.checkOutdatedBuildInterval`) and the live stream does it at once when it reconnects after missing changes, which a deploy's restart causes (`checkForNewVersion` in `app/composables/shell/newVersion.ts`, from `useAssemblyLive`). `app/plugins/new-version.client.ts` turns `app:manifest:update` into a toast that stays until closed, with «Recargar»; it never reloads on its own (half-written texts), except on the projection, which reloads at once (`isProjectionPath`). The session console has no button to reload its data: the live stream and its polling fallback keep it current, and a read that fails while the stream stays up is retried with backoff (`useRetryFailed`, as on Directo and the projection).
- A document on its way never shows as empty nor as the previous one: `CommonDocumentSkeleton` (a heading and paragraphs of lines in the container's type size) wherever a text or a PDF loads on the client (the agenda item reader, the projection and the live view's window while the Mesa switches documents, through `onlyForKey`), and each page of a PDF (`DocumentPdfPages`) shows a skeleton over its box until it is drawn.
- `ShellWelcome` and `app/components/shell/-welcome.ts`: the welcome, mounted client only by the default layout. It opens by itself until this browser closes it (`WELCOME_SEEN_STORAGE_KEY` in `localStorage`) and again from "Ayuda" in the user menu (`ShellUserMenu`). Like the language, the theme and the content preferences it belongs to the browser, never to the account: one account may be shared by several people (a council's account is the council). Never open it by itself or record it while an Admin impersonates (`welcomePending`). Audit rows `user.onboarding_seen` are from before. Its wording follows permissions and the member's kind (`welcomeAudience`; the CAS has its own, `cas`), never the role name alone.
- «Avisos» (`useNotices`, `ShellNotices`, `ShellNavbarToggle`; `GET /api/me/notices`): what others decided about the member's work. What each notice says, to whom and until when: [docs/notifications.md](docs/notifications.md#in-app-notices-avisos).
- `ShellPreferences`: language, theme and the content accessibility preferences as visible radio groups, shown by "Preferencias" in the user menu and by the welcome's last step. Add a preference there, never as a submenu of the user menu.
- `app/composables/assembly/-sections.ts` and `useAssemblySections`: the one list of an assembly's sections, for the sidebar and the phone toolbar of the hub. Add a section there, never in one of the two menus.
- The page URL of an assembly comes only from `assemblyPath`/`projectionPath` (`~/composables/assembly/-sections`, imported from there, never from a component), and that of a document from `documentPagePath` and, with an amendment open, `openAmendmentPath` (`app/composables/document/documentLinks.ts`, beside `amendDocumentPath` and `unreadAmendmentsPath`), which always encode (ARQ-24). Pages keep a local `documentPath` only as a thin wrapper over `documentPagePath(sectionPath(), slug)`; `hoja-de-control.vue` still builds its own (move it when touched). The API path of a document or an amendment comes from `documentApi(apiBase, id)` and `amendmentsApi(apiBase, documentId, amendmentId?)`, and an assembly's by id from `assemblyApi(id)` (`app/composables/document/-apiPaths.ts`); inside the hub a component reads `apiBase` from `useCurrentAssembly()`, never also as a prop (the control sheet's `History` and `PositionAnswer` and the review's `ValidatedList` no longer take it; the others drop it when touched).
- A modal's footer that lines its buttons up at the end wraps them (`flex w-full flex-wrap justify-end gap-2`, or `flex-wrap justify-end gap-2` through `:ui.footer`), so a long label never pushes a button off a phone's screen (ARQ-25; `app/components/-modalFooters.test.ts`).
- `HomeFold` (`app/components/home/Fold.vue`): the home page and the assembly overview keep at most three blocks in first plane, for every role: on the home page "Tareas pendientes" (last on the page, in the DOM too, when there is nothing to do), the next deadline of the calendar and the upcoming assemblies; on the overview "Tareas pendientes", the agenda summary and, beside it, the calendar, whose header carries the next deadline, with the assembly's figures under it in the same column; below lg the agenda summary lists its first six root items and its footer says how many more the full agenda holds («Ver N puntos más en el orden del día»), so the calendar under it stays near the top. Anything else goes under them in a `HomeFold`, folded by default and remembered per browser; never add a fourth block.
- First plane of a page: only notices about that page's own subject, each fact once and in its quietest form (a document's amendment deadline is the line in `DocumentHeader`, never a box as well; the hub's next deadline and its phone status button stay off a document's pages and the overview has its own block; the calendar's warnings are a box each only on the calendar page, one line on the overview that counts the milestones to review and links there, and a visible «Revisa este plazo» beside each milestone of the timeline, never a tooltip), and one main action, two at most. Everything else goes in a "Más" menu (`moreItems` on the document page and the agenda page; a lone entry shows as its own button). `ExportButton` with `hide-idle` is started from such a menu through its exposed `start`.
- Only `server/utils/domain/liveStateWrites.ts` writes the `live_state` row (ARQ-9): `ensureLiveState` creates it at the opening, and every writer (`endRecess` and the PUT `updateLiveState` in `assemblies.ts`, `writeLiveState` in `documents.ts` for the votes on screen and `clearLiveDocument`, `repointSession` in `agendaWrites.ts`, hiding the turns at the close in `speakers.ts`) goes through `applyLiveChange`, which writes the row and records `live_changed` (and `speakers_visibility_changed` when asked) with the payload `liveChangedPayload` builds, one shape per kind of move, the same stored bytes as before. Each writer keeps its reads, its locks and its effects: what goes on screen is marked once, by `applyOnScreenMarks` (`sessionProgress.ts`), called by the writer. Move the projection through one of them; `server/utils/domain/liveStateWriters.test.ts` refuses an `update`/`insert` of the row outside that module, and `liveChangedPayloads.test.ts` pins each writer's payload.
- `server/utils/live/hub.ts`: live updates through Postgres `LISTEN/NOTIFY` and SSE. The stream's heartbeat is a named `ping` event every 25 s (`liveHeartbeat`, `server/utils/live/sse.ts`), never an SSE comment. Audiences, what each event carries, resyncs and how pages refresh: [Live updates](docs/live-and-session.md#live-updates-the-hub-and-sse).
- `useLeaveGuard` (`app/composables/shell/useLeaveGuard.ts`): every screen with unsaved work, composers and forms alike, guards leaving with it (route leave, route update when the path changes, since another document is the same page remounted, never a query-only change; and `beforeunload`, so a reload or a closed tab asks too), never with its own guards. The one exception is the control sheet's `RowPanel`, which saves the observations before it asks. The read bar hides while a composer is open. Its optional `onDiscard` runs when the question was asked and the answer was to leave (never on a reload, whose answer the page never learns).
- `useDraftCopy` (`app/composables/amendment/useDraftCopy.ts`): the one local copy of a composer's unsaved work, in `localStorage` (never `sessionStorage`); a new screen with long unsaved writing uses it rather than its own storage. Detail: [useDraftCopy](docs/ui-and-accessibility.md#local-copy-of-unsaved-work-usedraftcopy).
- `useDirtyDialog` (`app/composables/session/useDirtyDialog.ts`): a console dialog that holds unsaved work is not closed by Escape or a click outside, and its X and «Cancelar» ask before discarding it; bind it as `:open`, `:dismissible="false"`, `@update:open="onOpenUpdate"` and `@close:prevent="onDismiss"`, never `v-model:open`. Detail: [useDirtyDialog](docs/ui-and-accessibility.md#console-dialogs-with-unsaved-work-usedirtydialog).
- `server/utils/auth/rbac.ts` and `server/utils/auth/roleSync.ts`: permissions and external role sync.
- `shared/constants/ids.ts` (the id patterns) and `shared/utils/schemas/primitives.ts` (their schemas and instants), `server/utils/validation.ts`, `server/utils/optimisticLock.ts` (`isStale`, `assertOptimisticLock`, `buildOptimisticLockCondition`, `keepUpdatedAt`), and `server/utils/errors.ts` (`throwMutationError`, `funnelUnhandledError`, `errorSummary`, `pgErrorCode`, `isUniqueConstraintViolation`).
- `server/utils/core/env.ts`: the server's one reader of the environment (Local Defaults); `server/utils/core/images.ts`: `sniffImageFormat`, an image's format by its bytes, `acceptedImageFormat` against the formats each caller takes and passes (a document's images, `DOCUMENT_IMAGE_FORMATS`), and `renderSquareWebp`, the square WebP of Sala's pictures and of the accounts' photos (`SQUARE_PHOTO`), whose SVGs go to `core/svgRender.ts` (ARQ-40). Every call to the Intranet goes through `intranetFetch(url, { accept, json?, authenticated?, redirect? })` (`server/utils/members/intranet.ts`): `Accept`, the token unless `authenticated: false`, `INTRANET_TIMEOUT_MS`, a `POST` with `Content-Type` when it has a JSON body; each caller keeps its own way of failing (`server/utils/members/intranetFetch.test.ts` pins what each sends).
- `server/utils/core/http.ts`: `fail`, `notFound`, `httpError`, `readBodyWith`, `readQueryWith` and `parseWith`, the one way to refuse a request and to read its body or query. They take any Standard Schema (`StandardSchemaV1`, copied in `server/utils/core/standardSchema.ts`) and return its output type (`SchemaOutput`, zod's `z.output`); an issue's path is its keys joined with dots (`issuePath`, a `{ key }` segment read as its key). `parseWith` and `readQueryWith` are synchronous and answer 500 to a schema that validates asynchronously (an async refinement, or a zod check that threw, which zod retries asynchronously: its error is logged under `http.schema`); only `readBodyWith` awaits one; `shared/constants/errorReasons.ts`, the catalog of refusal codes; `errorPayload` in `app/composables/api/useApi.ts`, the one reader of a failed request.
- `shared/utils/content/*`, the amendment engine:
  - `validateOps`, `diffPassage`, `findOverlaps`, `consolidate` and `previewAmendment`;
  - rendering, editor conversion and `globalReplaceOps`;
  - `transactionalSeed`, `sameBlockContent` and `sameIdSet` (`transactionalSeed.ts`): a transactional's starting text, merged as the approved text merges its sources (`consolidateApproved`; a source that still collides is skipped whole, the first that fits wins), and whether its draft was edited, for the members' composer and the Mesa's alike.
- `app/composables/session/sessionModel.ts` never rewrites an amendment rule that already exists in `app/composables/amendment/` or `shared/`; it imports it (the main author is `amendmentMainAuthor`, the order `compareAmendments`, who may be admitted `admissionEligible` and what may be reopened `AMENDMENT_REOPENABLE_STATUSES`, both in `shared/utils/amendmentStateRules.ts` with the server). Since `transactional.ts` imports `sessionModel.ts`, what both need goes to `shared/` or `workspace.ts`.
- `shared/utils/calendar.ts`, `shared/utils/votes.ts`, `shared/utils/slug.ts`, `shared/utils/assemblyName.ts` (an assembly's ordinal, short and full name) and `shared/utils/hash.ts` (`hashContent`).
- `shownFromWidth` (`app/utils/tableColumns.ts`): the `meta` of a `UTable` column hidden below a breakpoint (Usuarios, Miembros, the activity log and its impersonations); what a hidden column says goes under the cell that names the row, `sm:hidden` or `lg:hidden`, never a second component.
- `shared/utils/schemas/*`: Zod schemas matching `shared/types/api.ts`.
- A new or touched endpoint's JSON answer has its DTO in `shared/types/api.ts` (ARQ-48): the handler declares `Promise<Dto>` and the client reads it with that DTO, not a type of its own written in the page (`SessionDto`, `ExportJobStatusDto`, `ExportJobDto`, `RolesDto` among the last ones added). Still pending: `usuarios.vue` (`UserRow`, `UsersResponse`) and the export locale of `usePackageDownload.ts`.
- Every limit the server applies has one exported name in `shared/` (ARQ-18): a length in `shared/constants/<area>.ts`, imported by the schema that applies it (`DOCUMENT_TITLE_MAX_LENGTH`, `NOTE_MAX_LENGTH`, `GLOBAL_REPLACE_MAX_LENGTH`…), a size in bytes in `shared/constants/uploads.ts`. The schema's `.max()`, the client's `:maxlength` and its form checks import it; nobody writes the number again (`shared/constants/limits.test.ts` refuses a numeric `maxlength` in `app/`).
- `server/utils/export/*`: queue, storage and PDF building.
- Renderers only draw (ARQ-33): `render.ts`, `export/content.ts`, `pdfBuilder.ts`, `packagePdf.ts` and `docxWriter.ts` take their rules on the text from pure modules of `shared/utils/content/` that load no drawing engine: escaping from `escapeHtml.ts` (the one copy, also for the formulas' fallback and the emails; `render.ts` and `notifications/template.ts` re-export it) and links from `safeHref.ts`, both modules with no imports; what fills the approval line of a file from `approvalFill` (`approvalLine.ts`, for the PDF and the package's Word file); an amendment's typology from `amendmentTypology` (`ops.ts`, beside `changeKinds`) and its places from `amendmentLocations` (`locations.ts`), which `packagePdf.ts` re-exports; which change of format an annotated text shows and the words of its note from `isShownFormatSegment`, `formatChangeWords` and `formatNoteQuote` (`formatNotes.ts`); a run's link from `runHref` (`inline.ts`: its first safe link); a formula's MathML from `temmlMarkup` (`formula.ts`, for the screen and Word); amendment codes joined from `joinCodes` (`joinCodes.ts`). A new rule of this kind goes there, never into a renderer.
- A block's level is read through `clampListLevel` and `clampHeadingLevel` (`LIST_MAX_LEVEL` 6, `HEADING_MAX_LEVEL` 4, in `shared/types/content.ts`; ARQ-14): the schema, `lists.ts`, `editor.ts`, `render.ts`, `export/content.ts` and `docxWriter.ts` write no bounds of their own. A text's marks and formulas are cut into runs once, by `inlineRuns` (`shared/utils/content/inline.ts`), and where a list opens and what number an item shows is decided once, by `listPlan` (`lists.ts`), for the three renderers; `server/utils/export/renderGolden.test.ts` pins the HTML, PDF and Word output of a seeded corpus byte for byte, so a refactor of the walks must leave its hashes alone. The same `Block[]` is still walked three times (HTML, pdfmake, Word), so a new field of a block or a table touches, in this order: `shared/types/content.ts` and the schema (`shared/utils/schemas/content.ts`), `editor.ts` both ways (the editor's JSON and pasted HTML), `render.ts` with its classes in `main.css`, `server/utils/export/content.ts` (the PDF, the annotated diff included), `docxWriter.ts` (Word) and the DOCX import (`server/utils/content/docx.ts`); `listNumbers.test.ts` and the engine's fuzz keep the three in step for list numbers.
- The pure half of a rule (ARQ-29) lives in a module that loads no database, directly or through another import: `server/utils/domain/<area>Rules.ts` when only the server uses it (`speakersRules.ts`, `agreementsRules.ts`, `actorRules.ts` with the `can*` predicates and `actsFor`, which `actor.ts` re-exports), `shared/utils/` when the client needs it too. A rules module imports at runtime only `shared/` and other rules modules (`import type` is free); the module with the SQL imports or re-exports the rule, never defines it. `server/utils/domain/rulesImports.test.ts` walks each `*Rules.ts` (and `reviewState.ts`, `changes.ts`, `amendmentDependencies.ts`, `workRefs.ts`) with the TypeScript parser and fails on any other runtime import, and fails any `app/` file that imports the server (the lists of what still does only shrink). The table's store keeps another name (`calendarRulesStore.ts`).

Import `shared/` from `app/` through the `~~/shared/...` alias, never a
relative path. The SSR build kept shared modules external, and Rollup
rendered an external that was imported relatively as a wrong relative path, so
`pnpm build` failed in Nitro with "Could not resolve". The app no longer
renders on the server (`ssr: false`), but the rule stays: one way to import
`shared/`. Vitest resolves `~~` and `~` too (`vitest.config.ts`). ESLint
refuses a relative import of `shared/` in `app/**` (`no-restricted-imports`
in `eslint.config.mjs`); a later rule with that name for `app/` files must
repeat its pattern, since ESLint keeps one set of options per rule.

## Database And Migrations

- CUID2 primary keys use `text('id').primaryKey().$defaultFn(cuid)`.
- Timestamps use timezone-aware `timestamp({ withTimezone: true, mode: 'date' })`.
- `updatedAt` should use `.$onUpdate(() => sql\`now()\`)`. It is the optimistic lock's token and moves on every UPDATE of the row, whatever it changes. A write that must not make an open form stale (a stamp in no DTO, a renumbering, a cached file's name) sets `updatedAt: keepUpdatedAt(table.updatedAt)` (`server/utils/optimisticLock.ts`); never a bare `sql\`${table.updatedAt}\``.
- Self-referencing FKs may require raw SQL migrations.
- Query helpers take the types of `server/db/types.ts` (ARQ-30): `Tx`, an open transaction, and `Executor`, the database or one; never a local `Parameters<Parameters<typeof db.transaction>…>` (`events.ts` re-exports both). A query helper takes the executor first and required, never `executor = db`, and a handler passes `db`: a default of `db` or a fixed `db` reads outside the caller's transaction without a word, and holds a second connection while the first waits. A lock helper (`lockAssembly`, `shareLockAssembly`, `lockDocument`, `lockPlan`, …) and a helper that locks through one take `Tx`, since one called with `db` releases its lock as soon as its statement ends. The lock order and the scope of «never `FOR UPDATE`» are written in «Row locks» (`server/utils/domain/documents.ts`) and in docs/api.md: the rule is for that chain; outside it `FOR UPDATE` is deliberate where it stands (a delete, the outbox claim with `skipLocked`, the seating plan, leaf rows such as notes, corrections of form, the agreements record's texts and signings and `transactional_revisions`, `members` in the roster sync, `users` in role sync).
- A closed set of values is declared once in `shared/constants/` as `as const`, its type derived with `(typeof X)[number]` and a subset with `Extract<…>` or `as const satisfies readonly T[]` (ARQ-28); a schema column takes it as `pgEnum` when its values are stable, and as `text(...).$type<T>()` when one may be retired (Postgres cannot drop an enum value). A parameter or a field that carries one of its values takes that type, never `string`.
- Edit schema files first, then run `pnpm db:generate --name <change_in_snake_case>`, so the file says what it changes (`0061_agreement_record_signings`, not drizzle-kit's random `0054_tan_silvermane`). Migrations already generated keep their names: never rename a file in `drizzle/`.
- `drizzle/meta` is tracked, not ignored. `db:migrate` reads the journal to know
  what to apply and `db:generate` diffs the snapshots to emit the next
  migration, so a clone without it can do neither. Commit what drizzle-kit
  writes there; never hand-edit or reformat it.
- Do not edit existing migration files after they have been committed.
- A release must still run on the schema of the next one: the previous
  release keeps running while the migration applies, and after a
  `scripts/rollback.sh`. Drop or rename a table or column, or change the
  shape of a JSON column (`calendar_rules.quorum`, `assemblies.settings`,
  payloads, operations), one release after the code stops reading the old
  form, never in the same one; until then write or read both. Precedent:
  0021 dropped `headcounts.call` and changed `calendar_rules.quorum`, which
  the previous release read. For `users` it is mandatory: better-auth selects
  every column of the row on each request. `users.onboarding_seen_at` and
  `control_sheet_items.listed` / `listed_updated_at` left the Drizzle schema
  in 8c08dcb (8a95a53 still selected them) and were dropped by hand in
  0074, the release after.
  `pnpm db:generate` emits a drop as soon as a property leaves the schema:
  when the release that took it out needs a migration of its own, take the
  drop's statements out of that SQL and write them by hand in the next
  release (`pnpm db:generate --custom`), since the snapshot already says
  they are gone.
- The image ships `drizzle/meta/_journal.json`: `scripts/rollback.sh`
  compares it with `drizzle.__drizzle_migrations` and refuses, without
  `--force`, an image older than the database. `scripts/deploy.sh` dumps the
  database (`backups/db/asambleas-predeploy-<date>.dump`, the last 10 kept)
  before migrating and stops if the dump fails; DEPLOYMENT.md "Restaurar"
  says how to restore one.

## PDF Export

The flow (the job, the worker and its render process, storage, polling and download), the fonts, page breaks, alignment, the approval line, Word import, the documentation package, page numbers and CREUP's template are in [`docs/pdf-export.md`](docs/pdf-export.md).

- `POST /api/assemblies/[assembly]/documents/[document]/export` creates a pg-boss job (`enqueueExport`) on the one PDF export queue (`document-export`); the worker renders the PDF in a separate Node process (`renderPdf`), never in the request, and writes metadata and PDF to `EXPORT_STORAGE_DIR`; the client polls the status and downloads it.

Security and reliability:

- Download/status must verify the requester is the job owner or has the required permission.
- Do not store generated PDFs only in memory.
- The backup that cannot be skipped is `UPLOAD_STORAGE_DIR`: what was uploaded cannot be made again. `EXPORT_STORAGE_DIR` holds exports that can be made again, deleted 7 days after they finished (`data-retention`).
- Keep PDF labels localized and use shared assembly/date formatters.

pg-boss v12 reminders:

- `work(queueName, { batchSize: 1 }, handler)` receives `Job<T>[]`.
- Queues must exist before `send` or `work`: create them on boot with `createQueue` (idempotent).
- `send(queueName, data)` returns a job ID, or null when a singleton or `stately` job of the same `singletonKey` is already queued (nothing is queued then).
- From 12.38 (the version `package.json` requires), `update(queueName, data, { singletonKey })` and `upsert(queueName, data, { singletonKey, startAfter })` edit the queued job of that key (`upsert` queues one when there is none); `update` without `startAfter` keeps the job's start time, and a `startAfter: 0` brings it forward (the Drive queue relies on both).
- `getJobById(queueName, jobId)` requires queue name first.
- Common states: `created`, `retry`, `active`, `completed`, `cancelled`, `failed`.
- The app has one pg-boss instance, "app jobs" (`getAppJobs`, `server/utils/export/queue.ts`, 3 connections plus the LISTEN one; it was the export queue's): every queue and schedule registers on it through `onAppJobsStart` (the Intranet's daily jobs, `startIntranetSchedules`, and the email summaries, `startDigestSchedule`, too), never a `new PgBoss` of its own. The handlers live in `server/utils/` (the exports' in `server/utils/export/worker.ts`, `registerExportJobs`); `server/plugins/jobs.ts` only registers the starters and the `close` hooks, in the order the former separate plugins ran (`server/plugins/jobs.test.ts` pins it), and its `close` hook is the only one that stops the instance.
  It runs with `useListenNotify`: a queue someone waits for (both exports, the package, a text's pages, `seating-images`, `user-avatars`, `drive-sync`) is created with `createNotifiedQueue`, which also sets `notify` on a queue that already exists (`createQueue` leaves it as it was), so `send`, `update` and `upsert` wake its workers at once, and every `work()` on such a queue takes `NOTIFIED_WORK_OPTIONS` (`notifyPollingIntervalSeconds: 2`): a NOTIFY wakes each worker once and pg-boss forgets it at the next fetch, so with its 30 s backstop a worker slept 30 s after every job and a backlog (a room's photos or the avatars' backfill, one `insert`; exports queued behind a render; the hourly check's Drive syncs) drained one job per worker every 30 s (a test checks every notified queue's `work()`). The daily queues stay without `notify`, polled every 60 s.
  A start whose queues cannot be created stops that instance before it throws (`startExportQueue`), so no untracked instance keeps its connections and the next caller starts afresh.
- A job interrupted comes back by itself. At shutdown `stopAppJobs` waits for the jobs running inside Nitro's time for the `close` hooks (`appJobsStopTimeoutMs`: `NITRO_SHUTDOWN_TIMEOUT` less 1.5 s, 6 s at most; pg-boss's own 30 s outlasted Nitro) and pg-boss fails the rest, which spends one retry. After a SIGKILL or a crash, `heartbeatSeconds` (`JOB_HEARTBEAT_SECONDS`, on the exports, the package, a text's pages and `drive-sync`) hands the job back in a minute or two instead of at its expiry. So a handler must be safe to run twice: an export already written is not rendered over, package pieces are written atomically, and a Drive sync stops before its next write (`DriveSyncInterrupted`, never recorded as a failure).
- Every `new PgBoss` listens to `error` (`instance.on("error", …)` with `logError`) before `start`: a failed fetch is emitted, and with no listener the emit throws out of the worker's loop and stops it for good while the process lives on. `appJobsHealth()` (`server/utils/export/queue.ts`) gives the export instance's state (`unavailable` with no instance, `stalled` when a required queue has no worker (`REQUIRED_WORKER_QUEUES`: document export, package, `seating-images`, `user-avatars`, `document-images-cleanup`, `seating-photo-retention`, `data-retention`, and the Drive copy's two when it is configured) or an idle worker has not fetched for 5 minutes, otherwise `ok`) and the stalled queues, which `/api/health` reports as `checks.queue` and `stalledQueues` (degraded, never 503); one that lasts over 2 minutes is logged (`app-jobs.degraded`, `app-jobs.recovered`). The export worker registers its `work()` calls with `onAppJobsStart`, so they come up with the instance whoever starts it (the boot start, or a request after the boot start gave up). The seating images, photo retention, data retention, avatar and image clean-up plugins register through `onAppJobsStart` too, and a starter never calls `getAppJobs()` (it would wait for its own start): the avatar backfill gets the instance passed in.

## Security Checklist

- Auth required for all non-auth routes.
- Permission checked server-side for every protected operation.
- Admin APIs are not protected by UI checks alone: each one checks its permission server-side.
- Route params and body/query data validated before DB access.
- Mutations include CSRF and same-origin checks.
- Document content stored as validated blocks and rendered escaped; no raw HTML in `v-html`.
- Uploaded PDFs validated by type and file signature.
- Optimistic locking applied to shared updates.
- Unknown permission keys rejected, not silently ignored.
- Export downloads authorized.
- Every mutation leaves an event or an audit row (`recordEvent` / `recordAudit`).
- nuxt-security's `xssValidator` stays off: Zod, `blocksSchema` and escaped rendering cover XSS, and it refused plain texts such as «<<Ley>>» or «>50 %». Its rate limiter counts per IP plus the matching route rule, so it is off for `/api/assemblies/**`, `/api/exports/**` and `/api/me/**` (a whole room shares one IP); uploads, export requests, documentation package downloads, the room's cached images, the accounts' stored photos, the PDFs of documents, of the convocatoria and the signed ones (read in parts) and the room's sync with the Intranet keep buckets of their own (`UPLOAD_RATE_LIMIT`, `EXPORT_RATE_LIMIT`, `SEATING_IMAGE_RATE_LIMIT`, `AVATAR_IMAGE_RATE_LIMIT`, `PDF_FILE_RATE_LIMIT`, `SEATING_SYNC_RATE_LIMIT`, `PACKAGE_DOWNLOAD_RATE_LIMIT`, `DRIVE_RATE_LIMIT` in `nuxt.config.ts`; asking for the documentation package shares `EXPORT_RATE_LIMIT`). A new endpoint there that reads uploads or queues work gets its own `rateLimiter` rule, or it inherits `false`. Never put a security header in a plain `headers` route rule (nuxt-security turns it into a bucket of its own; use `security.headers`). `server/securityRules.test.ts` replays the module's rule resolution: keep it in step with `nuxt.config.ts` and re-derive it when nuxt-security is upgraded.
- The CSP allows `connect-src` `https://127.0.0.1:*` and `wss://127.0.0.1:*` and `frame-src` `afirma:` on every page, for AutoFirma (the acta de acuerdos is signed from its page, and a client-side navigation keeps the CSP of the page the app was loaded on). Nothing else is framed.
- The projection reads as the room (`?view=room`, `requireViewer`): only the Mesa may ask for it, and the answer is what an account that sees only what is public reads.
- Impersonation only for the real Admin role; the admin section, `/api/members` and `/api/calendar-rules` read-only while it lasts; `x-acting-user` on unsafe requests.
- An account deleted in the Intranet has no access (`accessRevokedAt`), checked on every request and found by the daily re-check even if it never signs in again; only an authenticated Intranet lookup gives it back.
- The Intranet token never travels over `http:` to a public host in production, and logs never carry an email (`accountRef`).
- Activity readers re-check visibility with the current actor and never show others' IPs or emails to non-Admins.
- Email notifications leave through the outbox after commit, are composed with the recipient's visibility, never carry document or amendment text, and never put an address in a log, an audit row or the delivery log.
- An executive office, the person who acted for it and its acronym in an amendment code never reach an account that may not see the offices (`canSeeExecutiveMembers`): the server answers the generic "CEA" everywhere a member leaves it, PDFs included, and never takes the generic id for a member. The only real offices such an account reads are in the amendment composers: the member list (`GET /api/members?for=amendment`, for accounts that present amendments), which says nothing about who presented what, and the real authors of a draft it may edit (`GET .../amendments/[amendment]/authors`, only while the draft can still be edited). Neither carries a person. Speaking turns are the one exception (user's decision of 2026-11-21): a turn names the office by its own acronym, with the person, for everyone (`toTurnDto` in `server/utils/domain/speakers.ts`).

## Formatting

oxfmt formats everything (JS, TS, Vue, Markdown, CSS, YAML, JSON), with
Prettier's style at 80 columns: `pnpm format` writes, `pnpm format:check`
checks, so run it alongside `pnpm lint` (ESLint no longer formats;
eslint-config-prettier only turns off the rules that would fight oxfmt).
`.oxfmtrc.json`'s `ignorePatterns` exclude generated output, the pnpm lockfile
and `drizzle/meta`; do not reformat those by hand. It leaves `package.json`'s
key order alone (`sortPackageJson: false`). ESLint stays until oxlint lints Vue
templates.

No HTML comment sits between the branches of a `v-if`/`v-else-if`/`v-else`
chain: Vue's dev compiler folds it into the next branch on the client only
(a Fragment there, the bare element on the server), so hydration failed while
the app rendered on the server; it no longer does (`ssr: false`), and the rule
stays so a template reads the same in both compilers. Put it
above the chain's head, inside a native-element branch whose first child is an
element, or in a `<template v-else…>` that carries the directive around the
branch; never inside a component branch, where it would become slot content.

## Dependencies

- Versions take `^` by default. An exact version (or `~`) only for a family released together (`@tiptap/*`, `@vueuse/*`, each family on one version) or for a version that breaks something concrete; the reason goes in the comment at the top of `pnpm-workspace.yaml`, since `package.json` takes no comments.
- `dependencies` is what ends up in `.output` or `dist/ops`; `devDependencies` is what only checks or builds. Add or remove a package with `pnpm add` / `pnpm remove`, so `pnpm-lock.yaml` follows (the image and CI install with `--frozen-lockfile`).
- Node is the image's (`node:24` to build, `gcr.io/distroless/nodejs24-debian13:nonroot` to run, both pinned in the `Dockerfile` by the digest of their index, the tag in a comment beside it, so moving Node or Debian means changing the digest, which is due whenever `scripts/deploy.sh` warns that a pinned tag now names another digest (a security release of Node or of distroless's Debian); `engines` in `package.json`, `target: "node24"` in `scripts/build-ops.mjs`, CI); pnpm is `packageManager`'s, through corepack, which Node 24 still bundles (Node 25 dropped it). 24 is the LTS line until 2028-04-30 (`>=24.11`, its first LTS release); Node 22 ends on 2027-04-30 and the -debian12 distroless images are no longer updated. Whatever the line, it must be 22.12 or later: the PDF render process (`pdfRender.ts`) loads pdfmake with `require()`, and pdfkit 0.21 under it requires packages that are ES modules only (`fontkit` 3, `linebreak` 2, `@noble/*` 2), which only `require(esm)` loads. `fontkit` stays on the major pdfkit depends on (`pnpm why fontkit` must show one version).
- Distroless has no fonts nor a fontconfig of its own, so librsvg (sharp's SVG reader, used for an account's SVG logo in Sala) left out a logo's `<text>`. The runtime image copies Liberation Sans (OFL, the PDF assets' files) and `deploy/fonts/fonts.conf` to `/app/fonts/` and sets `FONTCONFIG_FILE=/app/fonts/fonts.conf`, which names that folder, aliases every family a logo may ask for to Liberation Sans and keeps its cache in `/tmp/fontconfig` (the root is read-only, `/tmp` a tmpfs); `renderSvgInProcess` passes `FONTCONFIG_FILE` and `FONTCONFIG_PATH` to its process (`SVG_ENV_KEYS`), which sees no other variable. A logo already cached keeps its WebP without text until the Intranet gives it a new version (its name, and so its `immutable` cache, does not change). Checked by `svgRender.test.ts` only as far as the paths agree; that the text is drawn needs the built image.
- Review now and then with `pnpm outdated` and `pnpm audit`. pnpm waits a day for a new version (`minimumReleaseAge`, 1440 minutes by default; this repository does not set it): it resolves each range to the newest version at least a day old, so `pnpm outdated` may list a newer one. The built-in default is not strict (`minimumReleaseAgeStrict`): when no version a day old fits what was asked (`pnpm add some-package@<a version out today>`), pnpm installs the younger one, so wait for the day before adding or updating to it. Here we wait for the day rather than add a `minimumReleaseAgeExclude` to `pnpm-workspace.yaml`, except for an urgent security patch, whose exclusion is removed once the day has passed. `pnpm add` writes no exclusion; `pnpm audit --fix` does (each advisory's minimum patched version) unless it runs with `--no-add-release-age-exclusions` (pnpm 12.23 or later), and so does an install through a pnpr server, which this repository does not use.
- Every font that is loaded is self-hosted, none fetched at build time: Raleway from `server/assets/fonts` (`app/assets/css/fonts.css`, see above; the PDFs' sign font, Liberation Sans, sits beside it), Atkinson Hyperlegible and OpenDyslexic from `@fontsource/*` (`app/assets/css/main.css`, 400 and 700 with italics, Latin and Latin Extended). `--font-mono` is the system `monospace`; the theme names no family that is not loaded (ARQ-35 dropped Red Rose and Fira Code). A new font goes the same ways: Raleway's files self-hosted, any other family by `@fontsource/*` imported in `main.css`. The exports' colours, the text column and the email's primary are named once in `server/utils/export/brand.ts` (`BRAND_RED`, `TEXT_GREY`, `QUOTE_GREY`, `MUTED_GREY`, `LINK_BLUE`, `CONTENT_WIDTH`); Word drops the `#`, and `brand.test.ts` keeps `BRAND_RED`/`QUOTE_GREY` equal to the app's `--color-creup-red-900`/`--color-creup-dark-gray-900`. `@nuxt/fonts` is not one of our modules, and Nuxt UI, which depends on it, must not register it (`ui.fonts: false` in `nuxt.config.ts`): it fetched Atkinson from Google on every build.
- Nuxt UI depends on `@tiptap/*` and takes them as peers too, so after moving our exact `@tiptap/*` version run `pnpm update "@tiptap/*"`, which moves the ones it brings (`starter-kit`, `vue-3`, …) to the same version; `pnpm why @tiptap/core` must show one version. `@vueuse/*` stays on the major Nuxt UI and reka-ui depend on (14), so the main bundle does not carry another copy (vaul-vue, behind `UDrawer`, already brings 10).
- TypeScript stays on 6 (`^6`): vue-tsc 3.x resolves `typescript/lib/tsc`, which TypeScript 7 does not export, and typescript-eslint needs TypeScript's classic JS API. It moves when Vue's language tools (v4) and typescript-eslint support TypeScript 7.
- `nodemailer` ships its own types (from 10.0), so `@types/nodemailer` is not installed.
- Boot memory. `server/utils` is out of Nitro's auto-imports (detail in [`docs/performance.md`](docs/performance.md#boot-memory); `nitro.imports.dirs` in `nuxt.config.ts`), so import every util by path. Before that, all of them sat in `#imports`, which @nuxtjs/i18n's server runtime imports, and a parameter named like an export drew in its module.
  - The export code, `sharp` and the locale files load with their first use (`import()`), never at boot; a static import of any of them from a module a plugin or `server/handlers` reaches loads them at boot again (check with `pnpm build`; `lightRoutes.test.ts`).
- Client bundle. Every phone in the room downloads what a page imports, (detail in [`docs/performance.md`](docs/performance.md#client-bundle)), so code that only some readers use loads on demand.
  - The editor (tiptap, ProseMirror and Nuxt UI's `UEditor`) loads only to edit, through `Lazy…` components whose ref is null until their chunk arrives (use `?.`).
  - No regex in `app/` or `shared/` has a lookbehind (`(?<=`, `(?<!`): Safari before 16.4 cannot parse one, and the whole module fails on those iPhones. Check the character before a match in code (`matchesNotAfter`, `shared/utils/content/notAfter.ts`); `app/-noLookbehind.test.ts` reads every non-test file, comments included. A dependency the editor loads (marked, under `UEditor`) feature-detects lookbehind, but the minifier folds its probe to `true` (`(()=>{try{return!0}catch{return!1}})()` in the 2026-12-07 build), and its inline rules build a lookbehind with `new RegExp` at the chunk's top level: the editor still fails to load on iOS < 16.4 (open; readers no longer load it).
- `server/db/index.ts` keeps `import "dotenv/config"`: Vitest loads no `.env`; the suites that open a database (`*.db.test.ts`) get the scratch database's `DATABASE_URL` from `server/testing/dbEnv.ts` before it loads (dotenv never overrides a variable already set). Some ordinary suites need it too, since `server/db` and the auth module refuse to load without `DATABASE_URL`, `APP_SECRET` and the Google client (they never connect): CI copies `.env.example` to `.env`.
- Icons are Lucide (`i-lucide-*`, the only Iconify collection installed). A brand or a flag Lucide lacks goes as an SVG in `app/assets/icons`, the local collection (`i-local-<file name>`, `icon.customCollections` in `nuxt.config.ts`), with its source and licence in a comment above `<svg>`; never another `@iconify-json/*` collection, whose whole JSON the server bundles. Every Lucide icon the app names is in the client bundle (`icon.clientBundle`: the scan reads `app/**/*.{vue,ts}` and `shared/**/*.ts`); an icon whose name a template builds (`` `i-lucide-align-${align}` ``) is never seen by the scan and goes in `clientBundle.icons`, or it is fetched from `/api/_nuxt_icon` when it shows. The `local` icons stay on that endpoint (`ignoreCollections`): the Valencian flag alone is 11 KB gz.

## Commands

Every script in `package.json` (`postinstall` runs `nuxt prepare` on its own after `pnpm install`):

```bash
pnpm dev
pnpm build
pnpm preview
pnpm lint
pnpm lint:fix
pnpm format
pnpm format:check
pnpm typecheck        # nuxt typecheck: prepare, then vue-tsc -b over tsconfig.json's projects, on a 6 GB heap
pnpm typecheck:tsc    # vue-tsc -b --noEmit alone, on an already prepared .nuxt and a 6 GB heap (what verify runs)
pnpm test             # vitest run; skips the *.db.test.ts suites (they run only with DB_TEST set)
pnpm test:db          # vitest run --mode db: only the *.db.test.ts suites, on a scratch database it creates, migrates and seeds, then drops (TEST_DATABASE_URL, else DATABASE_URL's database + `_test`)
pnpm db:generate --name <change_in_snake_case>
pnpm db:migrate
pnpm db:seed
pnpm db:studio
pnpm db:reslug               # one-off slug recalculation (drizzle/reslug-documents.ts; DEPLOYMENT.md)
pnpm db:recode-amendments    # one-off amendment code recalculation (drizzle/recode-amendments.ts; DEPLOYMENT.md)
pnpm build:ops        # bundles migrate, the RBAC seed and the recalculations into dist/ops (scripts/build-ops.mjs, ENTRIES), which the image copies whole to /app/ops
pnpm i18n:check
pnpm i18n:audit-identical
pnpm i18n:unused # keys of es.json no code reaches (scripts/check-i18n-unused.ts, ARQ-37)
pnpm env:check # .env.example names every variable server/utils/core/env.ts reads (scripts/check-env-example.mjs, ARQ-44)
pnpm verify    # nuxt prepare, then lint, format:check, typecheck, i18n:check, i18n:audit-identical, i18n:unused, env:check and test side by side (scripts/verify.mjs); `node scripts/verify.mjs --tree-hash` prints the hash it stamps and verifies nothing
bash ./scripts/deploy.sh    # pnpm verify, then roll out on the VPS the image CI pushed for HEAD, waiting for it while CI builds it, as the web project's deploy.sh (DEPLOYMENT.md; clean tree, HEAD on origin/main, tag = the commit's first 8 characters in both places; stops when CI has no run for the commit, it failed, it passed without the image, or after DEPLOY_IMAGE_WAIT, 900 s); --build builds and pushes the image here instead, --allow-dirty the same for a dirty tree; asks before deploying while an assembly is in session, dumps the database before migrating; --seed also runs the RBAC seed
bash ./scripts/rollback.sh  # previous image; refuses one older than the database's migrations without --force (restore the pre-deploy dump first)
bash ./scripts/clone-prod-db.sh  # replace the local database and uploads with production's (DEPLOYMENT.md); backups/ keeps both sides; sessions and every drive_* row go, so the clone is bound to no Drive folder
```

## Verification Checklist

Run before handing off code changes:

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm i18n:check
pnpm i18n:audit-identical
pnpm i18n:unused
pnpm env:check
pnpm test
pnpm build
```

The type check covers every `.ts` in the repository: `tsconfig.json` references Nuxt's four projects and `tsconfig.scripts.json` (`drizzle/*.ts`, `scripts/*.ts` and the root `*.config.ts`, on Nitro's project). A `.ts` that none of Nuxt's four projects includes (they take `app/`, `server/`, `shared/`, `i18n/`, `modules/`, `nuxt.config.ts` and the root `*.d.ts`) goes into `tsconfig.scripts.json`'s `include`, or nothing checks it: `tsx` and esbuild strip types without reading them.

Test helpers live in `testing/` folders that Nitro does not scan and Nuxt does not auto-import (ARQ-45): factories of API DTOs in `shared/testing/` (`amendmentDto`, `voteDto` in `dtos.ts`: a suite passes its own defaults as overrides instead of copying the whole object), server-only doubles in `server/testing/` (`db.ts`: `describeDb` and the seeding of the `*.db.test.ts` suites, below), never a `__mocks__` folder inside `server/utils`. A production module's export that only tests call (to empty a cache or an in-memory store) ends in `ForTests` (`clearPermissionCacheForTests`, `resetPresenceForTests`…). Each static rule has one guard: «only recordAudit writes audit_log» is `traceability.test.ts`. No test reaches a real service: `server/testing/networkGuard.ts` refuses it and fails the test ([detail](docs/verification.md#no-network)); never weaken it, stub the call. `vitest.config.ts` turns on `unstubEnvs` and `restoreMocks`: before each test every `vi.stubEnv` is taken back and every `vi.spyOn` restored, so a suite stubs an env in `beforeEach` or in the test, never in `beforeAll` or at the top.

- The suites on a real database (`*.db.test.ts`) run with `pnpm test:db` on a scratch database; a suite wraps itself in `describeDb` and makes its own rows with `useScratchData()`, never depending on another suite's rows. Run it when touching the SQL or the transactions those suites cover; CI runs it after `pnpm verify`, on a PostgreSQL service. Detail: [`docs/verification.md`](docs/verification.md#database-suites).
- `pnpm verify` (`scripts/verify.mjs`) runs all of it except `pnpm build`, side by side after one `nuxt prepare`; `scripts/deploy.sh` and `.github/workflows/verify.yml` run it. A test never asserts on how fast the machine is: timeouts only catch a hang. Tests that spawn processes one after another go in several files. Detail: [`docs/verification.md`](docs/verification.md#pnpm-verify).

Also verify manually when relevant:

- unauthenticated users land on `/login`;
- Google sign-in calls role sync and preserves privileged roles, and an account the Intranet deleted is refused;
- admin pages reject users without `user:manage_roles` or `role:manage_permissions` server-side, only an Admin gives or takes the Admin role, and only an Admin changes Secretaría's and Presidencia's access;
- ES and EN UI both render new strings;
- document content stays block-based and escaped on render;
- amendment incorporation updates document content and history;
- PDF export survives app restart because files are persisted.

## Commit Guidelines

Use Conventional Commits:

```text
feat: add amendment proponent decision workflow
fix: preserve admin role during external role sync
docs: update deployment runbook
refactor: extract localized content helpers
a11y: add diff display preferences
```

Never add a `Co-Authored-By` trailer to a commit, nor a "Generated with" line to a pull request, unless `.claude/settings.json` sets `attribution.commit` (or `attribution.pr`). An agent that writes the change is the tool, not a co-author, even when the harness's default commit template suggests one. Commits are signed (`commit.gpgsign`); never bypass signing.
