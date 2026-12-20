# yondr-feedback — instructions for Claude

**Start with the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md)**:
the single source of truth for the whole platform (what runs where, sign-in without Cloudflare seats, portals, people
directory, operations, auto-fix, how we work, runbooks, decisions). If your change alters what it says, update it in
the same work (a PR in overyondr-website-v1).

The Yondr feedback tool: Worker `yondr-feedback` on `feedback.overyondrdev.com`. Any `*.overyondrdev.com` site or tool
adds it with one script tag (`public/widget.js`); the team reviews feedback at `/admin`. README.md has the embed
contract, JS API, data model, security model, deploy and rollback. Platform rules (sign-in, hosts, deploy lessons):
`Overyondrdev/overyondr-website-v1` → `docs/PLATFORM.md` and `docs/OPERATIONS.md`. Read them before changing sign-in,
CORS, hosts or deploys.

## Where things live
| Path | What |
| --- | --- |
| `src/index.js` | Routing, sign-in gate, static files, security headers |
| `src/http.js` | CORS origin rule and CSRF rule (the API's cross-origin contract) |
| `src/api.js` | The API (`/api/*`), incl. the admin-role rules (`adminChangeProblem`) |
| `src/schema.js` | D1 schema, applied automatically; additive changes only (`ADDED_COLUMNS`) |
| `src/decisions.js`, `src/decide.js` | Owner decisions (Implement / Deny / Later / Reject / Reopen, owners only), Implement's questions and progress with Ops, the "Still valid?" result (Already fixed) |
| `src/review.js`, `src/anchors.js`, `src/portals.js` | Asset review (README "Asset review"): avatars, Agree / Disagree (the `votes` table), @mentions, carry forward, an asset's review state and digest; the exact spot and shapes; who sees a portal's comments (asked of the portal as the person) |
| `src/ops.js` | Reports new/changed items to Yondr Ops (auto-fix triage, `feedback_critical`); no personal data |
| `src/client-errors.js` | Browser-error reports from embedding pages (`/api/client-errors`): redaction, rate limit, Ops forwarding |
| `src/auth.js` | Who is signed in (Yondr session; `DEV_EMAIL` locally; staging test sign-in) and their admin role |
| `src/notify.js`, `src/opsync.js`, `src/settings.js`, `src/people.js` | Emails to people under the platform's email rule (README "Emails to people"; Email settings at `/email`, `public/email.{html,js}`); routes Yondr Ops calls; tool settings; names from the people directory (read-only KV) |
| `src/staging.js`, `src/test-people.js` | The staging twin (test sign-in, reset, Outbox, test page, Ops simulator); fictional people |
| `e2e/` | Playwright end-to-end tests against staging (`npm run e2e:staging`) |
| `src/yondr-session.js` | **Unchanged copy** of `overyondr-website-v1/auth/src/session.js` (CI compares) |
| `src/yondr-fonts.js`, `public/yondr-type.css` | **Unchanged copies** of `overyondr-website-v1/scripts/shared/fonts.js` and `yondr-type.css` (CI compares): the brand fonts at `/fonts/*` from R2 (`YONDR_FONTS`, read only) for the admin, signed in only; never in the repository, never served to the widget's pages (README "Brand type") |
| `public/widget.js` | The embeddable widget (Shadow DOM, no dependencies); config parsing between `yfb-config` markers, error capture between `yfb-errors` markers |
| `public/admin.{html,js,css}` | Admin dashboard |
| `public/brand/` | Yondr wordmarks and the open-licence fonts Fraunces + Inter Tight (OFL): the widget's fallback type |
| `scripts/build-static.mjs` | Bundles `public/` into `src/static.generated.js` (git-ignored) |
| `scripts/check.mjs` | Repo rules: syntax, Wrangler safety, no personal emails, no Squarespace hosts, no secrets (`scripts/secret-scan.mjs`) |
| `test/` | `node --test`; `test/helpers.js` stands in for D1 with `node:sqlite` |

## Auto-fix
`.github/workflows/autofix.yml`, `autofix-guard.yml` and `autofix-report.yml` let Yondr Ops fix objective bugs from the
feedback tool, and build an owner's **Implement** requests, automatically (rules: overyondr-website-v1
docs/OPERATIONS.md §6.3; flow, setup and security: `Overyondrdev/yondr-ops` README "Auto-fix"). Only issues labelled
`autofix` by the ops account (variable `AUTOFIX_ACTORS`) start them, and nothing runs until the `OPS_INGEST_TOKEN`,
`ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` secrets reach this repository. The builder runs `npm run check`, `npm test`
and `npm run deploy:dry`; it may never change sign-in, routing and security headers (`src/index.js`, `src/auth.js`, the
session copy), CORS/CSRF (`src/http.js`), everything that talks to Ops or carries owner decisions (`src/ops.js`,
`src/opsync.js`, `src/decisions.js`, `src/decide.js`), the browser-error redaction (`src/client-errors.js`),
`src/ops-roles.js`, the schema and `migrations/`, staging and its fictional people, `scripts/`, `e2e/`, Wrangler/CI
config, dependencies and the tests of those areas (`FORBIDDEN`, checked twice). Its pull requests go live only after an
owner's **Approve and publish** in Ops, which asks the owner to try the branch on staging first (`npm run
deploy:staging`). The merge is not live until someone runs `npm run deploy`: Ops waits for that deployment (and reminds
the owners), then watches the feedback tool and reverts automatically if anything breaks (a revert needs a deploy too).
Keep `FORBIDDEN` identical in `autofix.yml` and `autofix-guard.yml`; changes to these workflows go through the owner
(CODEOWNERS `.github/`).

## Rules
- **Same data**: D1 `yondr-feedback` and KV `yondr-feedback-screenshots` hold live feedback. Schema changes must be
  additive and idempotent (nullable columns via `ADDED_COLUMNS`, `IF NOT EXISTS`); never drop, rename or rewrite.
  Locally use `--local` only; never run commands against the remote database without the owner's say-so.
- **Sign-in on everything** except `/widget.js`, `/brand/*`, `/robots.txt`, preflights and the signed one-click
  `/unsubscribe?t=` (email rule; the HMAC token only turns one optional email kind off for the person it names). Pages → 302 to
  `loginUrl(request)`, API → 401 JSON. No Cloudflare Access fallback. `workers_dev` and `preview_urls` stay `false`.
- **Keep `src/yondr-session.js` byte-identical** to `overyondr-website-v1/auth/src/session.js`. When that file
  changes, update this copy in a PR of its own.
- **CORS/CSRF**: credentialed CORS only for `https://*.overyondrdev.com` (localhost only with `DEV_EMAIL`); every
  state-changing request needs `X-Yondr-Feedback: 1` and an allowed `Origin`. Don't loosen these; keep the tests.
- Keep the API backwards compatible: embedded widgets update within 5 minutes (widget cache) but pages may stay open
  longer. Add fields; don't remove or rename them. `site` stays as an alias of `project`.
- Person fields use the shared directory picker (overyondr-website-v1 docs/PLATFORM.md §8); admin dashboard only, not
  the widget.
- Widget: no dependencies, Shadow DOM, keyboard operable, works at 375 px, `prefers-reduced-motion` respected. The
  website toolbar and tour stay behind `data-toolbar="website"`.
- **Never commit secrets or personal email addresses** (this repository is public). Owner lists are data in D1, not
  config. Tests and examples use the fictional people allowed in `scripts/check.mjs`. `DEV_EMAIL` only in `.dev.vars`.
- No new runtime dependencies (ask first). Dev dependencies: `wrangler`, and `@playwright/test` for `e2e/` only.
- **Staging first** (README "Staging"): `npm run deploy:staging`, end-to-end tests green (`e2e/`), then merge and
  deploy live. Staging-only code stays behind `STAGING = "1"` (`src/staging.js`); `scripts/check-staging.mjs` guards the
  config. Never `OPS_INGEST_TOKEN` or `RESEND_API_KEY` on staging; never real people or feedback in staging.
- **Ops ↔ feedback**: closing/reopening/deleting is reported to Ops (`src/ops.js`); Ops changes items only through
  `POST /api/ops/*` (`src/opsync.js`, token + CSRF), never back-reported. Emails: `src/notify.js`, the platform's email rule (handbook 06
  "Emails to people"): asks right away and not switchable, mentions after 10 minutes (opt-out), everything else in the
  app plus an optional roundup; each person chooses (Email settings in the widget and at `/email`); one per item per person per hour; tests in `test/email-rule.test.js`.
- Keep the Worker bundle well under 3 MB (`npm run deploy:dry` prints it; `public/` is capped at 1 MB at build).
- **Docs move with code**: a change to the embed contract, JS API, data model or admin updates README.md (it is the
  help for teams embedding the tool) in the same PR.

## How to ship a change
1. Branch from `main` (`feature/<name>` or `fix/<thing>`).
2. `npm ci` (first time), `npm run check`, `npm test`, `npm run deploy:dry`. All must pass.
   Then `npm run deploy:staging` and the end-to-end tests (`npm run e2e:staging`, or GitHub → Actions → E2E (staging)).
3. Commit, push, open a PR into `main` using `.github/pull_request_template.md`. Never push or force-push `main`.
4. **Merge when ready, yourself (squash) — don't wait for the owner** (owner's standing instruction, OPERATIONS.md §2):
   ready = the **build** check green, branch up to date with `main`, docs updated, no open review questions. Still ask
   first for: deleting data, DNS or Access changes, and anything the owner asked to approve.
5. Deploy: `npm run deploy` (see README "Deploy"), then check https://feedback.overyondrdev.com/admin and one embedding
   site, and say what you checked. Delete the merged branch.
