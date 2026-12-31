# Yondr feedback

A universal, pluggable feedback tool for Yondr's sites and internal tools on `*.overyondrdev.com`. Any page adds it
with **one script tag** and gets a "Give feedback" button: Yondr staff leave documented, individual feedback about the
page, or about **one specific asset** on it (an ad, a marketing request, a card design), with screenshots they can
mark up. The team reviews everything at **https://feedback.overyondrdev.com/admin**.

- Worker **`yondr-feedback`** on the custom domain **`feedback.overyondrdev.com`** (Cloudflare account
  `3fac6c19097c5692e17198cffa818085`).
- Data: D1 **`yondr-feedback`**, KV **`yondr-feedback-screenshots`**, Workers AI. The same database and namespace the
  website Worker used before this tool moved out of `overyondr-website-v1`: nothing was copied or migrated.
- Sign-in: the Yondr Google sign-in (`yondr_session` cookie from `auth.overyondrdev.com`), like every overyondrdev.com
  site. See `overyondr-website-v1/docs/PLATFORM.md`.
- **Staging twin**: Worker `yondr-feedback-staging` on **https://staging-feedback.overyondrdev.com** (own D1 and KV,
  fictional people, test sign-in, emails to an Outbox, nothing sent to Ops). Every change goes there first (*Staging*).
- No runtime dependencies. Plain JavaScript; dev dependencies: `wrangler`, and `@playwright/test` for the end-to-end
  tests against staging.

## Add it to a site or tool

```html
<script src="https://feedback.overyondrdev.com/widget.js" data-project="ads" defer></script>
```

Put it anywhere in the page (end of `<body>` is fine). It must be served from a `https://*.overyondrdev.com` page: the
sign-in cookie only reaches the API from those hosts, and the API only answers them (see *Security*).

| Attribute | Default | What it does |
| --- | --- | --- |
| `data-project` | the host's first label (`ads.overyondrdev.com` → `ads`; `overyondrdev.com`/`www` → `portal`) | Which site or tool the feedback is about. Lowercase letters, digits, hyphens; up to 40. |
| `data-asset` | none | A default asset id: all feedback from this page is about that item unless the person removes it. |
| `data-asset-label` | none | The asset's human name, shown to the person and in the admin. |
| `data-toolbar` | off | `website` = the website preview toolbar (All versions, V1/V2/V3 switch, Tour, Give feedback) and the first-visit tour. Only for the website (V1, V2, V3, portal). |
| `data-position` | `right` | Where the launcher tab sits: `right`, `left`, or `none` (no tab; open it from your own button). |
| `data-errors` | on | `off` = don't report this page's JavaScript errors (see *Browser errors*). |

Known projects: `v1`, `v2`, `portal` (website), `ads` (ad library), `requests` (marketing requests), `cards`
(Christmas cards). Any other id works; the admin shows it as is (add a friendly name in `PROJECTS` in
`public/admin.js` and `PROJECT_NAMES` in `public/widget.js`).

### Options per project

A project can have its own options in `PROFILES` in `public/widget.js` (pure, tested by
`test/widget-profiles.test.js`); every other project gets the default form unchanged:
- **Type labels**: its own names and hints for the seven types. The **stored** value is always one of `bug`,
  `design`, `content`, `idea`, `question`, `praise`, `other`, so the admin's filters and Yondr Ops (auto-fix looks only
  at `bug`) work as before. The admin shows the project's names too (`PROJECT_TYPES` in `public/admin.js`).
- **Topics** ("Which part?"): an optional select, preselected from the page's route until the person changes it, stored
  as `topic` (an id like `approvals`). Names in `TOPICS` in `public/admin.js` (keep in step; the test checks). The
  Inbox has a topic filter when a project with topics is selected, and admins can change an item's topic.
- **`private: true`**, for tools whose pages show confidential content: the feedback records only the route. `url` and
  `path` without query string or fragment, `pageTitle` = the screen's name from the route (not `document.title`), no
  headings or section trail, no text of a pointed-at element, no ids holding an email address, the referrer without
  query string. What the person types and the screenshots they choose to add are sent as always.

#### Marketing requests (`data-project="requests"`)

| Shown in the widget | Stored type |
| --- | --- |
| Something's broken | `bug` (the only one auto-fix looks at) |
| Hard to use | `design` |
| Wording or help | `content` |
| Idea or improvement | `idea` |
| Question | `question` |
| Love it | `praise` |
| Other | `other` |

**Which part of the portal?** (`topic`; preselected from the screen): Home, my requests & search (`lists`; `/`,
`/requests`) · New request form (`new-request`; `/new…`, `/requests/MR-n/edit`) · Request types & questions
(`request-types`) · Request page & status (`request-page`; `/requests/MR-n`) · Approvals (`approvals`; `/approvals`) ·
Questions & comments (`conversation`) · Files & deliverable review (`files`) · Notifications & email
(`notifications`) · Work queue (`queue`; `/queue`) · Reports & export (`reports`; `/reports`) · People & routing
(`admin`; `/admin…`) · Settings (`settings`; `/settings`) · or *Not sure / the whole portal* (no topic). It is private:
the page title sent is the screen ("Request MR-311", "Approvals"), never a request's title or contents.

#### Christmas cards (`data-project="cards"`)

On the staff pages of cards.overyondrdev.com (`/`, `/list`, `/admin`, `/closed-preview`), never on the public digital
card (`/holiday`). The same type labels as Marketing requests (*Something's broken* = `bug`, *Hard to use* =
`design`, *Wording or help* = `content`, *Idea or improvement* = `idea`, then Question, Love it, Other).

**Which part?** (`topic`; preselected from the screen): My list (`my-list`; `/`, `/list`) · Add client / address check
(`add-client`) · Admin list & filters (`admin-list`; `/admin`) · Verification messages (`verification`) · Export
(`export`) · Settings (`settings`) · Digital card (`digital-card`; `/closed-preview`) · Other (`other`) · or *Not sure /
the whole list* (no topic). It is private: these pages show client names and addresses, so only the route is sent and
the page title is the screen ("My list", "Card team admin").

#### Ad library (`data-project="ads"`)

The same type labels as Marketing requests (Something's broken = `bug`, Hard to use = `design`, Wording or help =
`content`, Idea or improvement = `idea`, Question, Love it, Other). **Which part of the ad library?** (`topic`;
preselected from the screen): Campaigns (`campaigns`; `/`, a campaign's overview) · Ads (browsing and details) (`ads`;
`/c/<campaign>/ads`) · Ads & copy editor (edit, upload, replace) (`editor`; `/c/<campaign>/edit`) · Review & approvals
(`review`) · Downloads & ad copy (`downloads`; `/c/<campaign>/copy`) · Supporting files (`files`) · Placements
(`placements`) · People & settings (`people`; `/people`) · or *Not sure / other* (no topic). Not private: the page title
and headings are sent as for the website.

#### Asset Library (`data-project="assets"`)

The same type labels as Marketing requests (Something's broken = `bug`, Hard to use = `design`, Wording or help =
`content`, Idea or improvement = `idea`, Question, Love it, Other). **Which part of the Asset Library?** (`topic`;
preselected from the screen): Home, search & browsing (`browse`; `/`, `/search`, `/c/<category>`) · Collections
(`collections`; `/collections…`) · Asset pages & guidance (`asset`; `/a/<id>`) · Downloads & sizes (`download`;
`/downloads`) · Typography & type tester (`fonts`) · Asset requests, "Can't find it?" (`requests`; `/requests`) · Upload &
import (`upload`; `/upload`) · Review & manage (`review`; `/manage`) · Insights (`insights`) · People & roles
(`people`) · Settings & usage (`settings`) · or *Not sure / other* (no topic). Not private: the page title and headings
are sent as for the website. On an asset page the library calls `setAsset(<asset id>, <title>)`, so those items carry the asset;
the admin shows it with **Open the asset** (`https://<the page's host>/a/<id>`, Asset Library hosts only; `assetLinkOf` in
`public/admin.js`).

### Feedback on one asset, without JavaScript

Any element with `data-yfb-open` opens the panel; `data-yfb-asset` (+ `data-yfb-asset-label`, `data-yfb-type`) makes
that feedback about one item:

```html
<!-- Ad library: a button on each ad card -->
<button type="button" data-yfb-open data-yfb-asset="ad-1842" data-yfb-asset-label="Spring 2027 · LinkedIn 1080×1080">
  Feedback on this ad
</button>
```

### Comments pinned to an asset

Owner's request, 7 Dec 2026: *"I want to see the feedback on the flyer itself. I want to see what part of the asset a
comment was left on, who left it and what it is. It's important that we know the exact spot where something was left.
… Admins and owners see everyones feedback. Regular users see their own feedback and any followup questions that
someone left to clarify. People see their feedback based on their login and the permissions that have been given per
subdomain portal. Feedback can be store on a master admin page for archives, but the majority of interaction needs to
be done on the asset itself."*

A page opts in per element; nothing changes on pages without these attributes.

```html
<!-- Each image people can comment on (here: both pages of a flyer) -->
<img src="…/page-1.png" alt="Flyer, page 1 of 2"
     data-yfb-annotate="usedufly1"          data-yfb-page="1"
     data-yfb-version="v_8c1d"              data-yfb-asset-label="US Education flyer · Option 1"
     data-yfb-surface-label="Page 1">
<!-- Optional: where the list of comments goes (an empty element; the widget fills it) -->
<div data-yfb-comments="usedufly1"></div>
```

| Attribute | What it does |
| --- | --- |
| `data-yfb-annotate` | The asset id (stored as the item's `asset` and as the anchor's `surface`). Required. |
| `data-yfb-page` | Which page of the asset this image is (default 1). |
| `data-yfb-version` | The asset version shown. Pins left on another version are drawn dashed and the thread says "Left on an earlier version". |
| `data-yfb-asset-label` | The asset's name, shown in the composer and the admin. |
| `data-yfb-surface-label` | How the spot is named ("Page 1", "Back", "Image"); default `Page <n>`. |
| `data-yfb-comments` | The list of comments for that asset (everyone's or the person's own, see below), with **Comment on this**, **Hide pins**, **General comment** and an Open / Done / All filter. Each entry is a button: it scrolls to the pin, highlights it and opens its thread (the keyboard path to every pin). |

What people get:
- **Pins**: small numbered markers at the stored spots (an area is drawn as a dashed box), in their own Shadow DOM
  layer (`#yondr-feedback-pins`, `z-index: 30`, under a sticky page header) over the image; done items are pale.
  They are focusable buttons named "Comment 3 by Val V.: <first words>". **Hide pins** hides them (remembered in this
  browser); a **Comment** button sits on the image's top-right corner (only when the image is at least 160 × 90 px).
- **Comment on this**: click or tap the spot, or drag over an area; with the keyboard, the arrow keys move a cross
  (Shift for small steps) and Enter places it; Escape cancels. A small composer opens next to the spot (type and
  message; a **bottom sheet** at 640 px and below, with the feedback tab hidden while it is open). **Post comment**
  sends it once (never retried); if it fails the text stays and the error says so.
- **Threads** open next to the pin: who left it (name from the people directory, never an email address), when, the
  type, the status, the spot ("Page 1, top-left (18%, 22%)"), the message and the replies. Anyone who sees the item but
  isn't its author can **Reply** or **Ask a question** (a follow-up question, labelled *Question*); the author sees
  "There's a question for you" and answers in the same box. The portal's admins and owners can **Mark done** /
  **Reopen**; the feedback tool's owners get **Implement**, **Later**, **Deny** and **Reject** right there (Implement's
  questions are answered in the dashboard). Feedback admins get a link to the item in the dashboard.
- `?comment=<id>` on the page's address opens it with that pin highlighted and its thread open (the admin, the emails
  and *My feedback* link there).
- `prefers-reduced-motion` turns the highlight pulse and the pop-in off. Reads are retried (three tries); if the
  feedback tool can't be reached the list says *"Comments couldn't be loaded. Try again."* and the page works as before.

**Who sees what** (enforced by the API, never by the widget; `src/portals.js`):
- The feedback tool's own **admins and owners** (D1 `admins`) see everything, as in the dashboard.
- The **admins and owners of the portal** the item belongs to (and, for the Asset Library, its **Reviewers**: they review
  assets in review; owner, 31 Dec 2026) see everyone's comments on that portal's assets. The
  feedback tool asks the portal itself, **as the person**: over a service binding to the portal's Worker it calls the
  portal's own role endpoint with **only the person's `yondr_session` cookie** (on staging also the staging test
  session), no token or shared secret; the answer `{ role }` is mapped per project (`PORTALS`) and cached for 60
  seconds per person. If the portal can't be reached (or isn't in `PORTALS`), the answer is **own only** for 10
  seconds, then it asks again.
- **Everyone else** sees only their own comments, with the replies and follow-up questions on them. Other people's
  items, pins and threads are never sent to them (404).

| Project | Binding | Asks | Sees everyone's |
| --- | --- | --- | --- |
| `assets` (Asset Library) | `ASSET_LIBRARY` → `yondr-asset-library` (staging: `yondr-asset-library-staging`) | `GET https://assets.overyondrdev.com/api/ops/my-role` | Brand admins (`admin`), owners (`owner`) |

Add a portal: a `services` entry in `wrangler.jsonc` (production → the portal's Worker; `env.staging` → its staging
twin, which `scripts/staging-rules.mjs` insists on), a `GET` endpoint in the portal answering `{ role }` for the
signed-in person, and a line in `PORTALS`.

JS API additions: `YondrFeedback.refreshComments()` reloads the comments of every asset on the page;
`YondrFeedback.commentCounts(['a', 'b'])` → `{ scope, counts: { a: { total, open } } }` (counts only for people who see
everyone's comments, `scope: 'all'`; otherwise `{ scope: 'own', counts: {} }`), e.g. for a compare view.

### Asset review

Owner's request, 7 Dec 2026: *"Users need to be able to click on a specific area and leave feedback … see the feedback
that's been left and then comment on it … I should see avatars on the asset where comments have been left so that i'm
not leaving the same feedback twice and so I can agree or disagree … Feedback is specific to the asset … marked up but
not cluttering the view … a world class asset feedback system."*

A portal can draw its **own** review experience on its assets and keep the comments here (this tool stays the master
archive). The **Asset Library** does (asset-library README "Asset review": click the asset to comment, avatar markers
and stacks, *Comments near here* with Agree / Disagree, threads, a review toolbar, versions and compare, a side panel,
the review state). It no longer uses the widget's pins on asset pages (`data-yfb-annotate` above still works for other
pages), and hides the widget's tab there with `YondrFeedback.setPosition('none')`; the tab is for feedback about the site.

What this tool adds for it (`src/review.js`, `src/anchors.js`; who sees what is unchanged, `src/portals.js`):
- **Avatars**: each item and reply carries `author: { initials, hue }` (initials from the directory name; `hue` 0–11, a
  stable colour per person; never an email address or a photo). When the directory has no name for the signed-in person
  (a real account on the staging twin, which has no directory), their own name comes from their session, so their own
  comments don't show "?" (owner's review, 8 Dec 2026).
- **Shapes** on an anchor: an area (`w`, `h`), an **arrow** (`shape: 'arrow'`, tail `x2`, `y2`; the tip is the spot) or a
  freehand **highlight** (`shape: 'pen'`, `points`, at most 80). The spot text says "arrow to …" / "highlight at …".
- **Agree / Disagree**: `POST feedback/:id/reaction { value: 1 | -1 | 0 }`, for anyone who can see the item. Stored in
  `votes` (one per person and item), so the item's `score` and the dashboard's **Most agreed** count them. Items and
  the list carry `reactions: { agree, disagree, mine, people: [{ name, value, initials, hue }] }`, only with items the
  person can see.
- **@mentions**: `mentions: [emails]` on a new item or a reply (work addresses only, at most 10; never in an internal
  note). A mentioned colleague may then read the thread, reply and react (`access.via: 'mention'`; not resolve), it is in
  their `annotations`, and they get **one email** ("<Name> mentioned you on <asset>", with the `?comment=` link) after
  10 minutes, under the email rule (*Emails to people*: three or more become one email, Mentions can be turned off).
  Table `mentions`.
- **Resolve your own**: the author of a comment on a portal's asset may mark it done (resolve) and reopen it
  (`PATCH feedback/:id { status: 'done' | 'reviewing' }`); other feedback stays with the admins, as before.
- **Place a general comment**: `PATCH feedback/:id { anchor }` adds a spot to an item that has none (its author, the
  portal's admins and owners, admins); it never changes a spot or the text (409 if it has one).
- **Carry forward**: `PATCH feedback/:id { carry_to: <version> }` adds a later asset version the thread still applies to
  (`anchor_carry`, listed as `carried`); the anchor stays as it was left.
- **Review state of an asset**: `GET reviews?project=&asset=` (anyone) and `POST reviews { project, asset, state,
  summary?, version? }` (admins, and the portal's admins and owners): `in_review` | `changes_requested` | `approved`,
  logged as `review_state`. Table `asset_reviews`.
- **Digest**: `GET annotations` for one asset adds `review` (everyone) and, for people who see everyone's comments,
  `digest` (counts by page and kind, open questions, `text`). `POST reviews/digest` adds `ai`: one Workers AI sentence
  grouping the open comments into themes (only the messages, emails masked; no names or ids). If AI fails, the counts
  still come back.
- `GET annotations` also returns `me: { name, initials, hue }`, `can_decide` (owners of this tool), `is_admin`,
  `visibility`, `can_manage`, `can_publish` and `frozen`.
- **Visibility** (owner, 7 Dec 2026: *"for now, until we get the tool working how we need it to work, allow everyone to
  see everyones comments and feedback. We will create a hierarchy later."*): the setting `review_visibility_<portal>`
  (Settings card in the dashboard; owners change it): **`everyone`** (default) = every signed-in person reads, replies
  to and reacts on every comment on that portal's assets; **`own`** = the earlier rule (the portal's admins and owners
  see all; others their own, threads they were @mentioned in and comments assigned to them). Enforced by the API.
- **The human workflow** (`src/workflow.js`; asset comments only, site feedback keeps Implement / Later / Deny / Reject):
  `POST feedback/:id/assign { email | null }` (the portal's admins and owners, the tool's admins; the person is emailed
  "… assigned you a comment on …" and sees `assigned_to_me`; items carry `assignee_person: { name, initials, hue }`,
  never the email) and `POST feedback/:id/state { state: open | in_progress | done | wont_change, reason? }`: the brand
  team sets any state; the assignee marks In progress or Done, puts In progress back to Open and reopens what they
  resolved (owner, 8 Dec 2026); the author resolves their own and reopens it. **Won't
  change** needs a reason, posted as a reply the author sees (status `wont_do`, `decision_reason`). New status value
  `in_progress`.
- **Approve and Publish**: only admins and the portal's admins and owners set the review state (Approved records
  `approved_by` / `approved_at`). `POST reviews/publish { project, asset, version, force? }`: **owners only** (of the
  portal or of this tool), **only when Approved** (and the approved version); open or in-progress comments are returned
  (409) unless `force` ("Publish anyway"). It **freezes** the review (`state: 'published'`, `published_by`, `published_at`,
  `published_version`, `publish_forced`, `open_at_publish`; activity `review_published`): every comment on the asset is
  read-only history (409 for new comments, replies, reactions, states and review changes, except for this tool's own
  admins tidying the archive). The portal then publishes the asset (the Asset Library: `publish_review`). `POST
  reviews/reopen { version }` (owners) starts a new round; the last publication stays on record (`review_reopened`).
- **Review rounds** (`src/rounds.js`; owner, 8 Dec 2026: *"we need a system that scales and can work in multiple complex
  scenarios"*; Ziflow / Filestage / Frame.io): one round per asset version, numbered, with a state, an optional due date
  (`YYYY-MM-DD`), named **reviewers** with a decision each (`pending` | `approved` | `changes_requested`) and
  **require_reviewers** (off by default: with it on, `POST reviews { state: 'approved' }` answers 409 until every named
  reviewer approved). `asset_reviews` stays the asset's current state and the current round mirrors it: an asset
  reviewed before rounds existed gets its round 1 when first read (nothing rewritten); a state change on a newer version
  closes the current round (outcome = its state) and opens the next; Publish closes it as published; Reopen review
  opens the next. `GET annotations` (one asset) returns `rounds: [{ number, version, state, label, current, due_at,
  require_reviewers, summary, closed_at, outcome, reviewers: [{ id, name, initials, hue, me, decision, label, comments }],
  decided, counts: { total, open, resolved, questions } }]` (no email addresses; a comment belongs to the round of the
  version it was left on or carried to; comments without a version to the current round). `POST reviews/round
  { project, asset, due_at?, require_reviewers?, add?: [emails], remove?: [reviewer ids] }` (admins and the portal's
  admins and owners; activity `round_updated`); `POST reviews/decision { project, asset, decision, note? }` (a named
  reviewer, for themselves; `round_decision`). **"Due soon"**: named reviewers still pending on an open round due today or
  tomorrow get one reminder email on a working day, 8:00–18:00 Eastern (sent from the notification flush that runs on API
  requests and Yondr Ops' 5-minute call; `round_reviewers.reminded_at`; it counts towards the ask's two reminders). A
  newly named reviewer gets one **"Please review"** email right away (an ask; never when you add yourself).


### JavaScript API

The script defines `window.YondrFeedback` when it has loaded (and fires a `yondrfeedback:ready` event on `window`).

```js
YondrFeedback.open({ asset: 'req-311', assetLabel: 'Request #311 · Trade show banner', type: 'design' });
YondrFeedback.open();                          // the page itself (or the default asset)
YondrFeedback.close();
YondrFeedback.setAsset('card-7', 'Card design 7'); // from now on, feedback is about this item (null clears it)
YondrFeedback.setProject('requests');          // rarely needed; prefer data-project
YondrFeedback.setPosition('none');             // hide the tab from now on ('right' | 'left' | 'none'), e.g. on pages with their own review tools
YondrFeedback.project();                       // current project id
```

- `open({ asset })` applies while the panel is open; when it closes, the page's default asset (from `data-asset` or
  `setAsset`) is back. `setAsset` changes that default, e.g. when a single-page app shows another item.
- `type` preselects one of `bug`, `design`, `content`, `idea`, `question`, `praise`, `other` (the stored values; a
  project's own labels for them are under *Options per project*).

### React (or any single-page app)

```jsx
// Once, e.g. in index.html: <script src="https://feedback.overyondrdev.com/widget.js" data-project="requests" defer></script>

function RequestPage({ request }) {
  // Feedback from this screen is about the request being shown.
  useEffect(() => {
    const set = () => window.YondrFeedback?.setAsset(String(request.id), `Request #${request.id} · ${request.title}`);
    if (window.YondrFeedback) set(); else window.addEventListener('yondrfeedback:ready', set, { once: true });
    return () => window.YondrFeedback?.setAsset(null);
  }, [request.id, request.title]);

  return (
    <button type="button" onClick={() => window.YondrFeedback?.open({ asset: String(request.id), assetLabel: request.title })}>
      Give feedback on this request
    </button>
  );
}
```

### Vanilla app

```html
<script src="https://feedback.overyondrdev.com/widget.js" data-project="cards" data-position="none" defer></script>
<script>
  document.querySelectorAll('.card-design').forEach((el) => {
    el.querySelector('.feedback').addEventListener('click', () =>
      YondrFeedback.open({ asset: el.dataset.id, assetLabel: el.dataset.name }));
  });
</script>
```

### The website (V1, V2, portal)

```html
<script src="https://feedback.overyondrdev.com/widget.js" data-project="v1" data-toolbar="website" defer></script>
```

`data-project` is `v1`, `v2`, `v3` or `portal` (the admin shows `v3` as "Website V3", the design concept on
`v3.overyondrdev.com`). On V1/V2/V3 the toolbar pushes the page down 44 px (top-pinned fixed/sticky
elements move below it) and links to the sibling hosts (`v1.`, `v2.`, `v3.`, the apex). The tour is 6 short steps: welcome,
the top bar (portal: pick a version), Give feedback, then it **opens the feedback tool** and points at the type buttons,
**Screenshot** and **Point at it** (ending with Done or Try it now). It is offered on a person's
first 3 visits (visit = back after 30+ min), once per visit; finishing ends it; the 1st skip points at the Tour button
and offers to resume next visit; the 2nd skip is final; part-way tours are still offered after visit 3. State is the
`yfb_tour` cookie on `.overyondrdev.com`. On the portal, the form asks whether feedback is about V1, V2, V3 or all of them, and any
`[data-yfb-tour]` element replays the tour.

## What people get

A launcher tab (or the toolbar button) opens a panel in a Shadow DOM (no style leaks either way), keyboard operable,
`prefers-reduced-motion` respected, full-width at 375 px:
- **New feedback**: type, details, priority; **Screenshot** (browser screen capture, one "Share this tab" prompt,
  then a mark-up editor: box, arrow, draw, highlight, text, blur, crop, undo), **Point at it** (pick the element),
  **Upload**, or paste/drop images (up to 6). Drafts are kept per page (and per asset) in the page's `localStorage`.
  When the type is **Bug**, a short notice under the message box (linked to it with `aria-describedby`, so screen
  readers read it with the box) says: *"Bug reports may be shared publicly to get them fixed. Please don't include
  personal or confidential details (names, emails, phone numbers, client information)."* (auto-fix may file the bug as
  a public GitHub issue; see "Yondr Ops").
- **My feedback**: the person's items on this page/item or everywhere, status, replies from the team, reply, withdraw
  while new. A dot shows new activity (this is where replies and status changes arrive: they are not emailed). At the
  bottom, **Email settings** (Asked to act, Mentioned, Everything else, and the roundup time when a roundup is picked; shown when emails are on, see *Emails to
  people*). Automatic comments from Yondr Ops show as "Yondr Ops · Automatic".
- **On this page** (only when an owner turns on *Staff can see everyone's feedback on a page*, see *Settings*):
  everyone's feedback on the same page (or the same asset): type, status, title, message, the author's name from the
  people directory as "First L." (never an email address), and **+1** ("me too") instead of sending the same thing
  again. Details, screenshots and comments of other people's items stay private.
- Alt+Shift+F opens or closes the feedback panel. The **Feedback** tab on the side of the page is always there (unless the
  page sets `data-position="none"`); closing the panel (× or Esc) never removes it.

### Where on the page (section)

When the panel opens, the widget notes **the section the person was looking at** (before the panel covers the page),
and sends it with the feedback as `context.section`. If they then scroll more than a third of a screen before sending,
it is taken again at submit; if they used **Point at it**, the pinned element's section wins. The section is the
innermost `section`, `article`, `[role=region]`, `[data-section-id]` or `main` child (at least 200 px / a quarter of
the screen tall) that fills most of the screen; the widget itself and the website toolbar are ignored. Sent:
`{ id, heading, selector, tag, index, count, trail, offset, scroll: { x, y }, viewport: { w, h }, at }`: the
section's id (or its heading's), its first heading (≤ 120 characters), a CSS path, its position among the page's
sections, a heading trail like `Home › How it works › Pricing`, and `at` = `open` | `submit` | `pin`. Only page
structure: never form values or anything typed, and no automatic screenshot.

**Open at this spot**: a page that embeds the widget, opened with `#yfb-at=<URL-encoded JSON { id?, s?, y? }>`,
scrolls to the element (`id`, else the selector `s`; the section rather than its heading when both match), outlines it
for about 3 seconds, or scrolls to `y` when neither is found, then removes the fragment from the address bar. Without
that fragment the widget never scrolls the page. The admin builds these links.

## Browser errors

Every page that embeds the widget also reports its own JavaScript errors (`window` `error` and
`unhandledrejection`), so broken pages show up without anyone filing feedback. Turn it off per page with
`data-errors="off"`.

- **What is sent**: the error message, the script URL without query string or fragment plus line:column, the page path
  (no query string or fragment) and a count. Email addresses are replaced by `[email]`. Nothing a person typed is ever
  read; an unhandled rejection whose reason isn't an `Error` or string is reported only by its type. Errors from
  browser extensions are ignored. The server cleans everything again (`src/client-errors.js`, plus `redact()`).
- **How much**: de-duplicated by message + source (repeats only add to the count); at most **20 different errors per
  page view**. Sent in one batch every 30 seconds and when the page is hidden or left (`fetch` with `keepalive`,
  `credentials: 'include'` and `X-Yondr-Feedback: 1`; `sendBeacon` can't carry the header). Reporting stops for the
  page view after a 401, 403 or 429.
- **Limits**: 60 requests per person per hour (429 + `Retry-After` after that), 20 errors per request.
- **Where**: the admin's **Errors** tab (by project and page, last 24 hours / 7 / 30 days).
- **Yondr Ops**: when a project's errors in the last 15 minutes cross a multiple of 10 (10, 20, 30, …), a
  `client_errors` event is sent to Ops (below).

## Admin

https://feedback.overyondrdev.com/admin (`/` redirects there). Overview (KPIs, AI summary, pipeline, by project, pages
and assets with most feedback, activity), Inbox (filters: search, status, type, **project**, **topic** (projects with topics), **asset**, priority,
owner, sort; each item shows **Page: title (path, project) · Section: heading** and **Open at this spot**), Board (drag between statuses), Themes & summary (Workers AI), Errors (browser errors from embedding
pages, by project and page), People & access, CSV export.
The admin uses the platform's **UI kit** (owner's decision, 12 Dec 2026; [handbook 13 "UI kit"](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/13-design-system.md#ui-kit-the-warm-a-look-the-sidebar-and-avatars)):
the warm "A" look and the light collapsible sidebar (`YondrShell.mount` in `render()`, `public/admin.js`): the six
sections with the open count on Inbox, **Search feedback** (`/`) to the Inbox search, All portals, Sign out and you.
`[` folds it to a 64 px icon rail (remembered per person); on phones it is a drawer behind the menu button. Every
person shown (authors, owners, voters, commenters, activity, People & access) gets their Google photo, else first and
last initials (`YondrAvatar`; staging shows initials). `public/yondr-ui.css`, `yondr-shell.js`, `yondr-avatar.js` and
the portal icon map `yondr-icons.js`/`.css` are unchanged copies of overyondr-website-v1 `scripts/shared/` (CI compares
them byte for byte). The admin's sidebar header shows the Feedback tile (`toolIcon`; handbook 13 "Portal icons"). Light only for now
(`<html data-theme="light">`). **The widget is not part of it**: it keeps its own look in its Shadow DOM.

A pinned comment shows **Spot: Page 1, top-left (18%, 22%)** in the Inbox row with **Open on the asset**, and its details
show a small drawing of the page (to scale) with the pin or area, the version it was left on and **Open on the asset, pin
highlighted** (`?comment=<id>`; for Asset Library items `https://<host>/a/<id>?comment=<id>`). Follow-up questions are
labelled *Question to the author* in the discussion. Asset Library items without a spot say *General (no exact spot)*.

Each item's details show the **Section** (heading, heading trail, "Section 3 of 7", when it was taken, CSS path) and
an **Open at this spot** link: the pinned element when there is one, else the section (id + selector), with the scroll
position as fallback. Older items without a section link to their saved scroll position ("Open at this spot"), or just
"Open page" when there is none.

Person fields use the shared Yondr people picker (`https://auth.overyondrdev.com/people-picker.js`,
overyondr-website-v1 `docs/PLATFORM.md` §8): type a letter or two of a name and pick from at most 6 people. That covers
an item's **Owner** (assignee: any Yondr person, cleared to unassign), the Inbox **owner filter** and **Add admin**
in People & access. People & access shows each admin's and contributor's directory name and title
(`auth.overyondrdev.com/api/people/lookup`), falling back to the email when the directory doesn't know them. The
admin page's CSP allows `https://auth.overyondrdev.com` in `script-src` and `connect-src` for this, and
`https://lh3.googleusercontent.com` in `img-src` for the Google photos (UI kit avatars); nothing else.
The widget doesn't load the picker.

Roles live in the D1 `admins` table: `owner` or `admin`. Admins see and manage all feedback and add admins; only an
owner can add owners, change an owner's role or remove an owner; nobody can remove themselves. Everyone else who
signs in sees an "Admins only" page (the widget works for every `@overyondr.com` person). **The last owner can't be
demoted or removed** (409 "This is the last owner").

### Owner decisions: Implement, Deny, Later, Reject

Owner's decision, 4 Dec 2026: *"as an owner I need the ability to have the system implement feedback from the feedback
widget, deny feedback, leave it for later, and reject feedback. The implementation needs to be seamless. If the feedback
is ambiguous then the owner should be prompted with questions t make it perfect."* (`src/decisions.js`, `src/decide.js`).

Every item still waiting for a decision (New, In review, Agreed, Planned) shows four buttons to **owners**, in the Inbox
row and at the top of the item: **Implement** (primary), **Later**, **Deny**, **Reject**. Admins and staff don't see them
and the API refuses them (403); only owners can set those statuses by hand too (Implementing only through Implement).
Every decision is in the activity log (`decided`) with the owner.

| Action | Status | What happens |
| --- | --- | --- |
| **Implement** | `implementing` | The system builds it (below). |
| **Deny** | `wont_do` (shown as **Denied**) | "We won't do this": valid but declined. Optional reason, posted as a reply the author sees (or a kind default); in the app, not emailed (*Emails to people*). |
| **Later** | `later` | Parked, out of the active queue (Open). Optional **remind me on** date (`remind_on`): Yondr Ops reminds the owners that day (`feedback_later_due`). Optional note for the team. **No email.** |
| **Reject** | `rejected` (shown to authors as Closed) | Not actionable: **duplicate** (of #n), **spam**, **not an issue**, **can't reproduce**, **other**. The author gets a kind reply for the category; the owner's note stays internal. |
| **Reopen** | `new` | From Later, Denied, Rejected or Already fixed. |

Inbox quick filters: **Open** (the active queue) · **New** · **Later** · **Implementing** · **Done** · **Denied** ·
**Rejected** · **Already fixed** · All. Ops' reminder links to `/admin#later`.

**Implement, step by step** (a single click; nothing to do in GitHub):

1. **Still valid?** first (below). Already fixed → the item moves to Already fixed, nothing is built. The page changed →
   "Implement anyway?".
2. **Ambiguity check** in Yondr Ops (Workers AI). Not clear enough → 1–4 short questions appear in the item, multiple
   choice plus "in your own words", with "What I'd build" to confirm and an optional note. **Build it** sends the answers
   back (at most two rounds). No issue is opened while questions are open, and the status doesn't change.
3. Ops says when the automatic builder can't take it: a change in sign-in, config, CI or dependencies, a repository
   without the builder, or one whose builder doesn't take owner requests yet → **Send it to the team** opens a normal
   issue with the brief (status Planned). The builder switched off in Ops is said plainly.
4. Clear → **Implementing**, with live progress on the item (refreshing every 8 seconds): **Queued → Building → Ready
   for your approval → Publishing → Live**. "Ready for your approval" links to the fix in Ops (**Review and approve in
   Ops**; nothing goes live without it) and the change on GitHub. Live → **Done** with *"Done: built automatically and
   live since …"*; the author sees it under My feedback. A build that fails → **Planned** with a team note (a person takes it).
5. The cost estimate (about $2 a run, and this month's spend) is shown with the questions.

### Still valid?

Owner's decision, 4 Dec 2026: *"the tool needs to check that the feedback is still valid … If it's clearly been fixed
then the feedback listing needs to not be valid for review any longer"*. Yondr Ops compares the item with the
repository's git history since it was left and the page's current source (its README "Still valid?"), before every
Implement, when an admin or owner clicks **Check now / Check again** on the item (`POST /api/feedback/:id/check`), and
daily for open items whose repository changed. Each item shows the latest result: **Fixed**, **Changed**, **Still
valid** or **Can't tell**, the summary (e.g. "the heading now reads X; changed in #12 on 28 Nov"), the evidence, the
commits and when it was checked. Only a clear **Fixed** moves an item still in review (New, In review, Agreed, Planned,
Later) to **Already fixed** (`already_fixed`): never deleted, under its own filter, **Reopen** if the check was wrong.
The author gets *"This was already fixed. Thanks!"* as a reply (in the app; *Emails to people*). Changed and Can't tell stay in review,
flagged on the item and in the Inbox row.


**How it reads** (owner, 25 Dec 2026: written for someone with no code experience; no verdict tag): the item shows
**Checked <date>**, a plain summary of what was found about this issue, and two choices while it is open: **Close it:
it's resolved** (status Done) and **It still needs work** (kept open; the card says who decided and when,
`validity_json.followup`; the next check starts fresh). The technical evidence (changes, links) is folded under *How
this was checked*. Inbox rows show a neutral "Checked <date>" chip. The stored result (`fixed` / `changed` /
`still_valid` / `cant_tell`) is unchanged and still drives Already fixed.
**Comments on Asset Library assets** (25 Dec 2026) are checked differently: a deck or flyer isn't code, so the repository
check could only say Can't tell. **Check again** asks the Asset Library, as the person, for the asset's current version
(service binding `ASSET_LIBRARY`): a newer version than the one the comment was made on (or, for a general comment, one
uploaded after it) is **Changed** ("A newer version of this asset is up: version 5 … check whether the comment still
applies"); the same version is **Still valid**. A new version is never Fixed: only a person can say the comment was dealt
with. Tasks, the Deck Builder, the Brand Schedule and V3 are checked against their repositories too (Ops' `VALIDITY_REPOS`,
25 Dec 2026): e.g. #183 and tasks-portal#23.

### Roles from Yondr Ops

Owners can also manage these roles in **Ops → People & roles** (owner's decision, 4 Dec 2026: one place for every
portal's roles). Ops never writes this database: it calls this tool's own endpoint, over its service binding `FEEDBACK`,
with the owner's own `yondr_session` (nothing else of theirs), `X-Yondr-Feedback: 1` and
`Origin: https://ops.overyondrdev.com` (`src/ops-roles.js`):

| Method + path | What |
| --- | --- |
| `GET /api/ops/roles` | `{ portal: 'feedback', roles: [{ id, label, admin }], none_label, hint, people: [{ email, name, role, locked, granted_by, granted_at }] }` |
| `PUT /api/ops/roles` | `{ email, role }` (`'admin'`, `'owner'` or `null` = no role) → `{ ok, changed, people }` |

Only **owners** may use it (admins and staff get 403). The usual rules apply (`@overyondr.com` only, owner rules), plus:
nobody changes their own role from Ops, and the last owner stays (409). Each change is in the activity log
(`admin_added` / `admin_removed`) with `"via": "ops"` and the owner who made it.

### Report & action plan (24 Dec 2026)
- **Overview cards** (owner, 25 Dec 2026: the six counters were "repetitive and not representative of the actual
  feedback"): one line of trend (new and closed this week, open now and a week ago), then four cards showing the feedback
  itself: **Needs attention** (confirmed critical, Critical?, high, or no change for 2 weeks), **Waiting on you** (a
  Critical? to confirm, a fix ready for approval, the builder's questions, a changed page), **New since your last visit**
  (the start of your previous visit in this browser, `localStorage yfb.lastVisit`; the last 7 days the first time) and
  **Where it comes from** (the three places with the most open feedback, with the AI theme most of it belongs to, or its
  most common kinds). They are **one card with four tabs** (owner: "all four … can be a single popup with different
  tabs"; arrow keys move between tabs; the tab you last chose is kept, else Waiting on you when something waits): the open
  tab lists its items or places in two rows that scroll sideways (arrows when there are more); *See all* and each place
  open the items dialog.
  Below *What matters most* (owner, 25 Dec 2026: the five panels took space and repeated the tabs): **Are we keeping up?**
  (new against closed per week for 8 weeks, a one-line verdict, typical time to close, the oldest open item, open items
  with no owner) and **What the team agrees on** (the five most-agreed open items), with **Latest activity** folded into
  one line. By project, by type, the pipeline bar and the pages and assets lists are gone (the tabs show them).
  Opening an item from the Overview and closing it brings you back where you were: the same tab and place on the page,
  the item ringed and tagged **Last opened**, scrolled into view and focused. The counters are the fallback
  while the full list loads.
  **Refreshing** (26 Dec 2026): the dashboard refreshes every 30 seconds while its tab is visible (a hidden tab waits and
  catches up when shown). The full list (up to 1,000 items) loads once and every 10 minutes; in between it asks only
  for what changed (`GET /api/feedback?scope=all&since=<ISO time>`, items updated after that moment) and merges it in.
- **Stat blocks** on the Overview open what they count in a dialog (all, open, last 7 days, high / critical open, each
  contributor's feedback, the most discussed); choosing an item opens it.
  Lists are grouped: **Needs attention** (open and critical/high, or no change for 2 weeks), **Open**, and **Closed**
  (folded). Each row leads with what was said (a CRITICAL / HIGH label and a coloured edge for urgent items), with status,
  comments, agree score and owner on the right and one quiet line of number, type, project, page, person and time.
  Quick views on top (All, Needs attention, Open, Closed, with counts); the finer filters are under **More filters**.
  **Priority (25 Dec 2026)**: people sending feedback no longer choose how important it is (the widget's "How important
  is it?" is gone; a `priority` sent by an older widget is ignored and authors can't edit it). Every new item starts as
  normal and Workers AI rates it in the background (`src/severity.js`: low / normal / high / critical with a one-line
  reason, following `SEVERITY_GUIDE`, which is the working definition until the owner changes it). The panel says who set
  it ("Priority rated by AI: …" / "set by an admin" / "not rated yet"); changing it overrules the AI for good
  (`priority_source = 'admin'`). Owners can have older open items rated with **Rate priorities with AI (n)** on Themes &
  summary (`POST /api/severity/rate-open`, 12 per click). **Critical means confirmed**: it shows as CRITICAL (red) only
  once an admin confirms it (`priority_confirmed_by` / `_at`; choosing Critical confirms it, any other change clears it);
  until then it reads "Critical? AI · check" (or "Marked critical · check" for older items) and the panel asks: Yes, it's
  critical / Make it high / Make it normal. Yondr Ops' `feedback_critical` alert fires when the AI or an admin makes an
  item critical.
  Each list has a **search box** (words, #number, person, page or asset) and **filters** that only offer what is in the
  list, with counts (status incl. Open / Closed, project, type, priority) plus **Sort** (newest, most urgent, most agreed,
  most discussed, oldest) and **Clear**. Theme "See all" lists use the same search and filters.
  Opening an item from one of these dialogs puts the dialog aside; closing the item's panel brings it back where you
  were (search, filters, sort, scroll, focus on that item), with the list reloaded so changes show. The item you opened
  is highlighted with a **Last opened** tag and scrolled fully into view.
- A theme's items show as readable rows (number, what it says, status) with **See all n** in the same dialog.
- **Report & plan** (`#report`): the AI summary now includes an ordered **action plan** (step, why, project, effort, the
  items it answers). Admins **agree** to it or **suggest changes** in plain words (the plan is rewritten, every request
  kept); `POST /api/summary/plan` `{ action: 'agree' }` / `{ action: 'revise', note }`, stored in the summary's content
  (`plan`, `plan_state`), logged `plan_agreed` / `plan_revised`. The **full report** lists every open item grouped by
  project, item (asset or page), project and item, or theme, sorted by priority, votes or newest. Once agreed: export
  **directions for an agent** (.md, steps with every item and the rules, plus JSON) and/or a **report for people** (.html).

## Yondr Ops: auto-fix and critical alerts

Every new item, and every change of **type** or **priority** (by an admin, or by the author while it is new), is
reported to Yondr Ops (`ops.overyondrdev.com`, repo `Overyondrdev/yondr-ops`) in the background (`src/ops.js`,
`ctx.waitUntil`: nobody waits for it and an ops outage never fails a request):

- `POST https://ops.overyondrdev.com/api/autofix/feedback`: ops **triages** the item for the auto-fix engine. Only
  **bugs** that are **objective** (verifiable: errors, broken links, a form that fails, broken layout at 375 px, text
  differing from its source, sign-in failures, missing images) can be fixed automatically; everything else, including
  subjective issues marked critical, goes to a person. Rules, flow and setup: the ops README, "Auto-fix".
- `POST https://ops.overyondrdev.com/api/events` with type `feedback_critical` when an item is created as, or changed
  to, **critical** (any type), so the people subscribed in Ops are alerted.
- `POST https://ops.overyondrdev.com/api/events` with type `client_errors` when a project's browser errors in the last
  15 minutes cross a multiple of 10 (sent from the request that crosses it). Body, exactly:
  `{ "type": "client_errors", "project", "count", "window_minutes": 15, "sample": [{ "message", "source", "page_path" }] }`
  (at most 5 samples, the most recent; already redacted).

Both send the shared secret `OPS_INGEST_TOKEN` (Worker secret, optional: without it nothing is sent) in `X-Ops-Token`.
**No personal data is sent** (the owner accepted public auto-fix issues on that condition): no author, assignee, voter or
commenter; `redact()` in `src/ops.js` removes from the title, message, URL, path, page title and asset: e-mail
addresses; phone numbers (international and local formats, e.g. `+44 20 7946 0958`, `(415) 555-0100`); street
addresses (house number + street word, e.g. `12 High Street`, `5 rue de la Paix`) with the town and postcode/ZIP
after them; UK postcodes anywhere; and secrets: URL parameters whose name contains key/token/secret/password/auth/
session/signature/code, Bearer/Basic credentials and well-known token formats. Dates, times, versions, ids and paths
stay. Ops runs the same `redact()` again before opening an issue (keep the two copies identical). Screenshots are only
referenced by their path here (`/api/attachments/<id>`, which needs a Yondr sign-in), never sent. Sent fields: `feedback_id`, `reason` (`created`/`updated`), `project`, `asset`, `type`, `priority`,
`status`, `title`, `message`, `url`, `path`, `page_title`, `screenshots`, `admin_url`, `created_at`.

Careful: the text of an item that ops sends to the auto-fix engine ends up in a GitHub issue in a **public**
repository. The widget's bug notice tells people not to put personal or confidential information in bug reports.

**Closing, reopening, deleting** (reason `status` / `deleted`): when an item moves into or out of **Done** or **Won't
do**, or is deleted or withdrawn (`status: "deleted"`), the same report goes to `/api/autofix/feedback`, so Ops can
stop a queued fix, tell the owners about one under way (never merged or reverted automatically) or triage it again.

**Implement and Still valid?** (above): `POST https://ops.overyondrdev.com/api/autofix/implement` and
`POST …/api/autofix/validity`, synchronously (the owner is waiting for the questions), with `X-Ops-Token`, the same
redacted fields as above plus the section heading and trail, `created_at`, the owner's answers (question + answer,
redacted), note, interpretation, `confirmed`, `round`, `mode` (`check` / `team`) and `validity_ack`. No author, no
owner's name. Later, Rejected and Already fixed count as closed, like Done and Won't do.

### From Ops

Ops calls this tool over its service binding (`FEEDBACK`), with `X-Ops-Token: <OPS_INGEST_TOKEN>`, `X-Yondr-Feedback:
1` and `Origin: https://ops.overyondrdev.com` (no sign-in cookie; the token opens only these three routes,
`src/opsync.js`):

- `POST /api/ops/autofix` `{ feedback_id, autofix_id, event, live_since? }`. `verified` → status **Done** and a public
  comment *"Fixed automatically — live since 3 Dec 2026, 14:05 UTC. If it still isn't right, reply here."*;
  `reverted` / `rejected` → back to **In review** with a comment that the team looks at it again. An item an admin
  marked **Won't do** keeps its status and gets an internal note. Comment author and activity actor: `yondr-ops`.
  Once per fix and event; the author sees it under My feedback (not emailed). These changes are never reported back to Ops.
- `POST /api/ops/autofix` `{ feedback_id, autofix_id, event: "progress", state, kind?, issue_url?, pr_url?, message? }`:
  where a fix stands (`queued`, `building`, `awaiting_approval`, `publishing`, `failed`, `cancelled`, `with_team`), shown
  on the item. An item being implemented that fails or goes to the team becomes **Planned** (team note). Once per state.
  `live` only confirms a fix the `verified` event already made live (it never makes an item live by itself). The item's
  `implement_state` is the one source of where it stands: `implement.state` in the API always equals it, and every
  outcome or progress event keeps the stored `implement_json.state` in step.
- `POST /api/ops/autofix` `{ feedback_id, event: "validity", validity: { result, summary, evidence, checked_at, commits } }`:
  Ops' daily "Still valid?" result (no `autofix_id`); Fixed closes an item still in review as Already fixed.
- `POST /api/ops/notify`: sends what waited (the hour, mentions, daily summaries, reminders; *Emails to people*). With
  nothing waiting, no ask to remind and no review due, one read and done.
- `GET /api/ops/health` (token only; no Origin or CSRF header needed): Ops' deep check `deep:feedback`. One
  `SELECT 1 … FROM feedback LIMIT 1`, timed, no schema check; answers `{ ok: true, db_ms }` (200) or `{ ok: false }`
  (503) and nothing else. Without the right token: 401.

In the admin, each item's details have an **Auto-fix** row linking to its status in Ops
(`https://ops.overyondrdev.com/#autofix/feedback/<id>`), where admins see the timeline, can mark it objective or
subjective, and can revert a fix.

## Emails to people

The platform's **email rule** (overyondr-website-v1 handbook 06, "Emails to people: one rule for every portal"; owner,
20 Dec 2026: *"I want to ensure that people aren't receiving too many emails. We need to follow best practices"*). An
email has to need the person; everything else stays in the app. All emails come from **feedback@overyondrdev.com**
("Yondr Feedback").

| Kind | What sends it here | When | Switch off? |
| --- | --- | --- | --- |
| **Asked to act** | A **question** to an item's author ("Ask a question"; *"Please answer: a question about your feedback #n “…”"*); a comment **assigned** to someone (*"Please handle: a comment on <asset> assigned to you"*); a **named reviewer** added to a review round (*"Please review: <asset> (round n)"*); their reminders | Right away | No (shown locked in Email settings, with the reason) |
| **Mentioned** | An **@mention** on a thread (asset review; *"<Name> mentioned you on <asset>"*) | After 10 minutes; three or more waiting become one email (*"3 mentions for you: …"*) | Yes (on by default) |
| **Everything else** | Replies and **status changes** for an item's author (In review, Done, Denied, Closed, Already fixed, a verified auto-fix, Won't change with its reason), the overdue note for the person who asked | **In the app only**: the widget's My feedback (a dot shows new activity) and the Dev Portal home (*needs you*) | Optional **daily or weekly roundup** (off by default) |

Those are the **defaults**; each person changes them in **Email settings** (below; handbook 06 "Email settings: each
person chooses", owner, 20 Dec 2026: *"not a one size fits all"*).

**Limits.** Never an email about your own action (not even an app note). At most **one email per item per person per
hour** for mentions and updates: they wait for the item's next email. **Asks are never held back by it** (handbook PR
#148): a question, an assignment or a review request goes right away even if that item emailed the person in the last
hour, and whatever was waiting for that item rides along.
The same ask is never sent twice (table `email_asks`, unique per ask and person: re-adding a reviewer or re-assigning to
the same person sends nothing new). **Reminders only for asks, at most two**: after **2** and **5 working days**
(Monday–Friday, America/New_York); a review's **"due soon"** reminder (the day before its due date) counts as one of the
two. Two working days after the last reminder the ask is **overdue**: it shows as overdue on the Dev Portal home for
both people, and the person who asked gets **one** note (in the app, or in their roundup; never an email). At most
**10 mention emails per person a day** (right-away mentions); the rest wait for the person's roundup (or stay in the app).
Reminders go out only on **working days, 8:00–18:00 Eastern**; asks and mentions go out when they happen (unless the
person chose otherwise). A roundup is never sent empty. Later, Implement (while it is being built) and reopening from Later are not news at all.

**Every email**: a subject that names the item and what is needed, one button to the item (the page, or the pinned
comment with `?comment=<id>`), a plain-text part, *"You're getting this because …"*, a footer link to **Email settings**
(`/email`), `List-Unsubscribe` and Reply-To the person who acted (when one person did). For mentions and roundups,
`List-Unsubscribe` is a **one-click** link (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`, RFC 8058) that
sets that kind to Off for that person (a roundup with both mentions and everything else turns both off); for asks it
opens Email settings.

**Email settings** — in the widget's **My feedback** tab and on its own page, **https://feedback.overyondrdev.com/email**
(any signed-in person; every email links there). That page is **Your profile**: your Google photo (or initials), name,
email and role first, then Email settings; in the admin dashboard your profile picture at the foot of the sidebar opens
it (owner, 20 Dec 2026: "my profile access should be through my profile picture in the bottom of the nav"). Three rows, each a choice (default first); the roundup fields appear
only when a roundup is picked. **Subscribe** = turning a kind (or a roundup) on here.

| Kind | Choices |
| --- | --- |
| **Asked to act** | Email right away · Email twice a day (9:00 and 14:00 Eastern, working days: what waited comes together in one email in that hour, so an ask after 15:00 waits for the next 9:00; reminders come with those emails). Never off |
| **Mentioned** | Email right away (after 10 minutes, bundled) · Hourly roundup (at most one mention email an hour, listing the mentions since the last) · Daily roundup · Weekly roundup · Off (the app only) |
| **Everything else** | Off (the app only) · Daily roundup · Weekly roundup |
| Roundups | **Roundup time** 8:00–18:00 Eastern (default 9:00), **Weekly on** a day (default Monday), **Only on working days** (default on; a weekend weekly roundup then comes on Monday). One email per person listing everything waiting for that roundup; never empty. A kind on a roundup gets no separate emails |

`GET /api/me` → `email_settings: { asks, mentions, other, hour, day, working_days, summary, choices: { asks, mentions,
other, hours }, timezone, url }`; `PATCH /api/me { asks?, mentions?, other?, hour?, day?, working_days? }` (400 for
anything else, e.g. `asks: 'off'`). Older choices carry over without rewriting rows: **"Email me about my feedback"
off** (`email_me = 0`) is *Mentioned: Off*, and the Asset Library's **"Daily digest"** (`digest = 1`) is *Everything
else: Daily roundup at 9:00*. The older `PATCH /api/me { email_me }`, `{ digest }` and `{ summary: 'HH:MM' | null }`
still work, and `email_me`, `digest` and `digest_me` are still in the answers.

**One-click unsubscribe** — `/unsubscribe?t=<token>` is the one path besides the widget and brand files that needs **no
sign-in** (mail apps call it without cookies). The token is `base64url(email).kind.HMAC-SHA-256` (kind `mentions`,
`summary` (everything else) or `roundup` (both) only), with a key derived from the Worker's email secret (`RESEND_API_KEY`; on staging the staging-only
`STAGING_TEST_PRIVATE_JWK`; an optional `EMAIL_LINK_SECRET` overrides both), so no new secret: rotating the key only
retires older links ("open Email settings"). GET shows a button and changes nothing (link scanners); POST turns that
one kind off for the person it names. A forged, altered or unknown token is a 400 that changes nothing; `/unsubscribe`
without a token redirects to Email settings.

- Sending (`src/notify.js`): Resend, with the `RESEND_API_KEY` secret on this Worker (Resend → API Keys, *Sending
  access*, domain `overyondrdev.com`, which is verified). **Without the key nothing is queued or sent** and the Email
  settings are hidden in the widget; the admin's Settings card says "Emails: off".
- What has to wait (the hour, a mention's 10 minutes, roundups, twice-a-day slots, reminders) is sent by the next API request (at
  most once a minute) and by Yondr Ops' 5-minute run (`POST /api/ops/notify`). This Worker has no cron of its own: the
  account's 5 cron slots are used.
- `author_notices.outcome`: `sent`, `bell` (in the app only), `summary` (waiting for the person's roundup; still
  `sent_at IS NULL`), `gone` (item deleted, mention or assignment removed), `failed` (not retried), `expired` (news
  older than 3 days that never went out; 9 days for news waiting for a roundup).
- On staging, emails go to the **Outbox** (`/__staging/outbox`, with their headers and Reply-To), never to an inbox.
  `POST /__staging/flush { minutes }` (CI key) sends what is waiting as if it were that many minutes later (the e2e
  tests use it for the 10-minute mention wait).
- If an email doesn't arrive at work, Gmail may be filtering it: IT adds `overyondrdev.com` to the approved senders
  (Google Admin console → Apps → Google Workspace → Gmail → Spam, phishing and malware → Spam; handbook runbook
  "Email isn't arriving").

## Settings

People & access → **Settings** (admins see it; **only owners change it**; `GET/PATCH /api/settings`; logged as
`setting_changed`):

| Setting | Default | What it does |
| --- | --- | --- |
| Staff can see everyone's feedback on a page (`page_visibility`: `own` / `staff`) | `own` (off) | On: the widget's *On this page* tab and +1 (above). Off: everyone sees only their own feedback. |
| Everyone sees all comments on the Asset Library's assets (`review_visibility_assets`: `everyone` / `own`) | `everyone` (on) | *Asset review*: on, every signed-in person sees every comment on an asset; off, the brand team sees all and others their own. |

The card also says whether emails are on, sums up the email rule and links to your Email settings (`/email`).

## Staging

**Every change goes to staging first** (handbook 08 "Every change goes to staging first"; recipe: overyondr-website-v1
`docs/PLATFORM.md` §9). The staging twin is the same code as Worker **`yondr-feedback-staging`** on
**https://staging-feedback.overyondrdev.com** (`env.staging` in `wrangler.jsonc`), with its own D1
`yondr-feedback-staging` and KV `yondr-feedback-screenshots-staging`, fictional people only (`src/test-people.js`: Ada
Owner, Ben Admin, Cy Staff, Dee New, and the Asset Library twin's Val Viewer, Colin Contributor, Bea Brand-admin and
Oscar Owner, so its end-to-end tests can pin comments; Oscar is an owner here too; and Lee Library-owner, an owner of
the library who is NOT an owner or admin here, the way the real owners use staging), a red **STAGING** ribbon on the admin and staging pages, and:

- **CORS**: staging answers only `https://staging-*.overyondrdev.com` (the portals' staging twins and its own pages), so
  a staging portal can load `https://staging-feedback.overyondrdev.com/widget.js`; live sites can't write into staging.
- **No Ops**: nothing is reported to Yondr Ops (no `OPS_INGEST_TOKEN`, and the code refuses on staging anyway).
  Implement and "Still valid?" use a stand-in for Ops (`src/decisions.js` `stagingImplement`, `src/decide.js`
  `stagingValidity`): "vague" or short items get two questions, "sign-in" is a forbidden area, "already fixed" / "page
  changed" in the text give those results; the Ops simulator moves an Implement on (building, ready for approval, live).
  `e2e/decisions.spec.mjs` runs the four actions, the question flow, progress and the check through the real UI.
- **Emails** go to the Outbox. **Test sign-in** (`yondr_test_session`, staging key `STAGING_TEST_JWK`) only when
  `STAGING = "1"`; `scripts/check-staging.mjs` (in `npm run check`) fails if production ever gets staging settings, or
  staging shares a host, database, KV namespace or a secret that sends email or reports to Ops.
- **Staging tools** (`/__staging/`): try it as a test person (owners from the staging secret `STAGING_OWNER_EMAILS`),
  **the test page** with the widget (`/__staging/test-page`, `?project=requests` for that project's types and
  "Which part?", `?toolbar=website` for the website toolbar and tour), the Outbox, *Pretend Yondr Ops fixed something* (verified / reverted / rejected, or an Implement's progress, through the real code,
  `POST /__staging/ops-event`), start again with sample feedback, **the asset review demo** (`POST /__staging/seed-review`,
  CI key or owner: fictional comments, reactions, a question, a mention, two versions and the review state on the Asset
  Library twin's flyer `smprevdemo`), CI keys. *Try it as someone else* also accepts an owner coming from a portal's
  twin (Origin `https://staging-*.overyondrdev.com`, with a `return` address on a staging host), so the Asset Library
  twin's button signs in on both. Every `/__staging/` path is a 404 in production.

| Command | What |
| --- | --- |
| `npm run deploy:staging` | check + test + `wrangler deploy --env staging`, then starts the end-to-end tests on GitHub |
| `npm run e2e:staging` | Playwright against staging (`STAGING_TEST_SESSION_KEY=…`; `E2E_CHROME=/usr/bin/google-chrome` to use an installed Chrome) |
| `npm run seed:staging` | reset staging with the sample feedback |

**End-to-end tests** (`e2e/`, workflow *E2E (staging)*: after a staging deploy, on demand and weekday mornings; actions
pinned by SHA, traces off, skipped until the secret exists): the journey (Cy sends feedback from the test page with a
type and a part and no screenshot → Ben triages it in the admin: filters, status, owner, reply → Cy sees it under My
feedback with no email → Ben asks Cy a question and Cy gets one email in the Outbox (subject, why, settings link,
Reply-To, List-Unsubscribe) → a simulated verified auto-fix makes it Done with the automatic comment → Ada turns on the
visibility setting → Dee sees Cy's item by name and +1s it → Cy changes Email settings in the widget and on `/email`: Mentioned off, a weekly roundup) and permissions
(signed out, staff vs admin vs owner in the UI and API, CSRF, staging-only CORS, the live tool refuses a test session)
the **pinned comments** (`e2e/pinned.spec.mjs`, on the test page's sample flyer, `?annotate=1`: Cy pins a comment
at a spot → it is there after a reload → Dee can't see it → Ben asks a question in the pin's thread → Cy answers → Ada
finds the spot in the dashboard and its link opens the page with the pin highlighted → layout at 375, 768, 1280)
the **asset review API** (`e2e/review.spec.mjs`: the demo seed, who sees what, Agree / Disagree, a mention emailed
to the Outbox after its 10 minutes (`/__staging/flush`), resolving your own, the review state and digest; the viewer itself is tested in the Asset Library)
and the **layout check** (`e2e/layout.spec.mjs` with `e2e/layout.mjs`, a byte-identical copy of the canonical helper
overyondr-website-v1 `scripts/layout.mjs`, at 375, 768 and 1280 px; `LAYOUT_WIDTHS=1024,1440` for others, `LAYOUT_SHOTS=<dir>` saves a
screenshot of each state): every admin view, an item with a screenshot and page/section/asset context, the enlarged
screenshot, "Admins only"; and the widget inside its Shadow DOM (`root: '#yondr-feedback'`) on the test page: the tab,
the open panel with a screenshot, My feedback, and with `?toolbar=website` the website toolbar and the tour. It fails on
horizontal scroll, text on a screenshot or preview in the same card, clipped headings/labels/buttons, and the tab
covering anything to read or press (handbook 13: previews and text never overlap; leave room for the feedback tab).

**The one owner step**: open https://staging-feedback.overyondrdev.com/__staging/ signed in with your own account →
**Create a CI key** → add it as the repository secret `STAGING_TEST_SESSION_KEY` (the page links to the form).

**One end-to-end run at a time** (26 Dec 2026): the feedback tool's staging twin is shared by its own suite and the
Asset Library's review suite, and a reset by one wiped the other's data mid-run (a different test failed on each run).
Every run now claims the twin's lock first (`POST /__staging/lock` with a CI key and an `owner`; held → 423, the run
waits up to 25 minutes) and releases it at the end (`POST /__staging/unlock`; global-setup / global-teardown). A
crashed run's lock expires by itself after 30 minutes; the lock survives a reset.

## Data model (D1 `yondr-feedback`)

| Table | What |
| --- | --- |
| `feedback` | One item: `author_email`, `project`, `asset`, `asset_label`, `topic` (part of the tool, see *Options per project*; NULL if none), `url`, `path`, `page_title`, `type`, `priority`, `status`, `title`, `message`, `assignee`, `tags` (JSON), `context` (JSON: viewport, scroll, browser, pinned element), `section_json` (JSON: the section in view, see *Where on the page*; NULL on older rows), `score`, `comment_count`, `attachment_count`. `site` is the legacy name of `project` (kept equal to it). |
| `attachments` | Screenshot metadata; the image is in KV under `shot/<id>` |
| `comments` | Replies; `internal = 1` = admin-only note; `kind = 'question'` = a follow-up question to the author (2026-12) |
| `votes` | Agree (+1) / disagree (−1) per admin |
| `activity` | Audit trail (created, updated, commented, admin_added, …) |
| `admins` | `email`, `role` (`owner` / `admin`) |
| `summaries` | AI summaries (JSON) |
| `client_errors` | Browser errors: `project`, `page_path`, `message`, `source`, `count`, `first_seen`, `last_seen` (one row per project + page + message + source; no user) |
| `client_error_hits`, `client_error_limits` | Short-lived counters for the 15-minute Ops window and the hourly rate limit (keyed on a SHA-256 of the email); rows older than a day are pruned |
| `settings` | Tool settings (`page_visibility`), who changed them and when |
| `notify_prefs` | Each person's Email settings: `asks_mode`, `mentions_mode` (NULL = follows the older `email_me`), `other_mode` (NULL = follows the older `digest`), `roundup_hour`, `roundup_day`, `working_days`; bookkeeping `summary_sent_on`, `weekly_sent_on`, `mentions_sent_at`, `asks_slot`; no row = the defaults (*Emails to people*) |
| `author_notices` | News for one person about one item (`status` / `comment` (+ `question`) / `mention` / `assigned` / `overdue`), `sent_at` and `outcome` (`sent`, `bell`, `summary`, `off`, `gone`, `failed`, `expired`) |
| `email_asks` (2026-12) | Every ask (`question` / `assigned` / `review`, `ref`, `recipient`, `asker`, `asked_at`), unique per ask and person; `reminders` (≤ 2), `reminded_at`, `overdue_at`, `done_at`. Never deleted |
| `feedback` (2026-12) | Owner decisions: `decided_by`, `decided_at`, `decision_reason` (Deny), `reject_category`, `duplicate_of` (Reject), `remind_on` (Later, `YYYY-MM-DD`), `implement_state` + `implement_json` (Implement: questions, interpretation, answers, round, estimate, progress, links), `validity_state` + `validity_json` (Still valid?). New status values `later`, `implementing`, `rejected`, `already_fixed` (`wont_do` is Denied). `migrations/0007_owner_decisions.sql` |
| `feedback` (2026-12) | Pinned comments: `anchor_json` (`{ surface, page, x, y, w?, h?, version?, ar?, label? }`, x/y/w/h from 0 to 1 of the displayed image, `ar` its width / height) and `anchor_text` ("Page 1, top-left (18%, 22%)"); both NULL for general comments and every older row. `migrations/0008_anchors.sql` |
| `feedback` (2026-12) | Priority by AI: `priority_source` (`ai` / `admin`; NULL = the sender's choice from before 25 Dec 2026), `priority_reason` (the AI's line). `migrations/0013_priority_source.sql` |
| `feedback` (2026-12) | Critical confirmed: `priority_confirmed_by`, `priority_confirmed_at` (set when an admin chooses Critical; cleared by any other priority change or the author's edit). `migrations/0012_priority_confirmed.sql` |
| `mentions` (2026-12) | Asset review: people @mentioned on a thread (`feedback_id`, `email`, `by_email`, `comment_id`); they may then see and reply to it |
| `review_rounds`, `round_reviewers` (2026-12) | Review rounds: one per asset version (`number`, `version`, `state`, `due_at`, `require_reviewers`, `summary`, `closed_at`, `outcome`) and their named reviewers (`email`, `decision`, `decided_at`, `reminded_at`). `notify_prefs.digest`, `digest_sent_at`: the daily digest. `migrations/0010_review_rounds.sql` |
| `asset_reviews` (2026-12) | Asset review: an asset's review state (`project`, `asset`, `state` in_review / changes_requested / approved, `summary`, `version`, `updated_by`, `updated_at`) and its latest digest (`digest_json`, `digest_at`). `feedback.anchor_carry`: versions a thread was carried forward to. `migrations/0009_asset_review.sql` |
| `ops_syncs` | Auto-fix events Ops reported (`autofix_id`, `event`), so a retry changes nothing twice |
| `activity` actions | also `setting_changed` and `ops_autofix` (actor `yondr-ops`) |

`src/schema.js` checks the schema on the first request of each isolate with **one read** of `schema_meta`
(`schema_version`); it runs the DDL (tables, missing columns, indexes, backfill) only when the stored version is older
than `SCHEMA_VERSION`, then records the new version in the same batch (the version only goes up). **Changing `SCHEMA`,
`ADDED_COLUMNS` or `AFTER` means bumping `SCHEMA_VERSION`** (`test/schema-version.test.js` fails until you do and
update its fingerprint). Before December 2026 every cold start ran the whole DDL: about 30 sequential D1 round trips,
1.5–7 s, often enough to trip Ops' deep check (`migrations/0011_schema_meta.sql`). Changes must be **additive and
idempotent** (new nullable columns via `ADDED_COLUMNS`, `CREATE … IF NOT EXISTS`); `migrations/` documents the same SQL.
The 2026-11 upgrade added `project`, `asset`, `asset_label` and backfilled `project` from `site`; browser-error
reporting added the three `client_error*` tables (`migrations/0003_client_errors.sql`); 2026-12 added
`feedback.section_json` (`migrations/0004_section.sql`) and the nullable `feedback.topic`
(`migrations/0005_topic.sql`), then the `settings`, `notify_prefs`, `author_notices` and `ops_syncs` tables
(`migrations/0006_notify_settings.sql`).

## API

`https://feedback.overyondrdev.com/api/…`, JSON, signed-in only (401 otherwise).

| Method + path | Who | What |
| --- | --- | --- |
| `GET me` | anyone | `{ email, role, isAdmin, email_me, digest, emails_on, page_visibility, email_settings: { asks, mentions, other, hour, day, working_days, summary, choices, timezone, url } }` |
| `PATCH me` | anyone | `{ asks?, mentions?, other?, hour?, day?, working_days? }`: Email settings (older `{ email_me }`, `{ digest }`, `{ summary }` still work) |
| `GET annotations?project=&asset=<id>[,<id>…]` | anyone | The comments on these assets this person may see (*Comments pinned to an asset*), oldest first: `{ scope: 'all' \| 'own', via: 'admin' \| 'portal' \| 'own', can_manage, items: [{ id, project, asset, asset_label, type, priority, status, title, message, created_at, updated_at, anchor, anchor_text, open, replies, awaiting_author, mine, author_name }] }` (no email addresses; `anchor: null` = a general comment) |
| `POST feedback/:id/reaction` | anyone who can see the item | `{ value: 1 \| -1 \| 0 }` → `{ id, reactions }` (*Asset review*) |
| `GET reviews?project=&asset=`, `POST reviews`, `POST reviews/digest` | anyone / admins and the portal's admins and owners | An asset's review state and digest (*Asset review*) |
| `POST reviews/round`, `POST reviews/decision` | admins and the portal's admins and owners / a named reviewer | The current round's due date, reviewers and "require approval"; a reviewer's decision (*Review rounds*) |
| `POST reviews/publish`, `POST reviews/reopen` | owners (of the portal or this tool) | Publish an Approved review (freezes it) / start a new round (*Asset review*) |
| `POST feedback/:id/assign`, `POST feedback/:id/state` | the portal's admins and owners, admins; the assignee and author for some states | Asset comments: assign, Open / In progress / Done / Won't change (*Asset review*) |
| `GET annotations/counts?project=&asset=a,b` | anyone | `{ scope: 'all', counts: { a: { total, open } } }` for people who see everyone's comments, otherwise `{ scope: 'own', counts: {} }` |
| `GET feedback/page?project=&path=&asset=` | anyone | With `page_visibility = staff`: `{ enabled: true, items: [{ id, project, asset, asset_label, path, type, priority, status, title, message, score, comment_count, created_at, mine, author_name, my_vote }] }` (no email addresses); otherwise `{ enabled: false, items: [] }` |
| `GET settings` / `PATCH settings` | admins / owners | `{ settings: { page_visibility }, emails_on, email_mode }` / `{ page_visibility: 'own' \| 'staff' }` |
| `GET feedback?scope=mine\|all&project=&topic=&asset=&status=&type=&priority=&assignee=&author=&path=&q=&sort=&limit=` | anyone (`all` = admins) | List. `asset=` (empty) = page feedback only; `site=` still works as `project=` |
| `POST feedback` | anyone | `{ project, asset?, assetLabel?, topic?, type, priority, message, title?, url, path, pageTitle, context, screenshots: [{ dataUrl, width, height }] }` → `{ id }`. `context.section` is optional (older widgets don't send it); it is cleaned (known fields only, clipped) and stored as `section_json`. `anchor` (optional) is a pinned comment's spot `{ surface, page, x, y, w?, h?, version?, ar?, label? }` (cleaned by `src/anchors.js`; anything invalid is dropped and the item is a general comment) `topic` is optional (an id; anything else is stored as none) |
| `GET/PATCH/DELETE feedback/:id` | author (limited), admin, or the portal's admins and owners (read, and `status` `done` / `reviewing` only) | Detail / edit / withdraw or delete. The detail adds `item.author_name`, `item.mine`, `comments[].author_name` and `access: { via, can_status }` |
| `POST feedback/:id/comments`, `POST feedback/:id/vote` | author, admin, or the portal's admins and owners (comments) | Reply (`internal` for admins; `kind: 'question'` = a follow-up question, from anyone but the author) / vote. With `page_visibility = staff` anyone may vote `1` (or `0` to take it back) on any item |
| `POST feedback/:id/decision` | **owners** | `{ action: 'implement' \| 'deny' \| 'later' \| 'reject' \| 'reopen', reason?, remind_on?, category?, duplicate_of?, note?, answers?: [{ id, answer }], confirmed?, mode?: 'team', validity_ack? }` → the item (as `GET feedback/:id`). 403 for admins and staff; 503 for Implement when Ops isn't connected |
| `POST feedback/:id/check` | admins, owners | "Still valid?" now → the item |
| `POST ops/autofix`, `POST ops/notify`, `GET ops/health` | Yondr Ops (token) | See *Yondr Ops* → *From Ops* |
| `GET/PUT ops/roles` | owners (their own session, from Ops) | See *Admin* → *Roles from Yondr Ops* |
| `GET attachments/:id` | author or admin | Screenshot image |
| `POST client-errors` | anyone (60/hour) | `{ project, page_path, errors: [{ message, source, count, page_path? }] }` (≤ 20) → 202 `{ accepted, forwarded }` |
| `GET client-errors?project=&days=` | admins | `{ items: [...], byProject: [{ project, n, distinct_errors, last_seen }] }` |
| `GET stats`, `GET/POST summary`, `GET/POST/DELETE admins`, `GET export.csv` | admins | Dashboard data |

Every item (list and detail) has `section`: the section object above, or `null` for older items; and `implement` and
`validity` (parsed, or `null`). `PATCH feedback/:id` with `status` `later`, `wont_do`, `rejected` or `already_fixed` is
owners only (403); `implementing` only through Implement (400). `export.csv` has a
`section` column (its heading).

**Brief hiccups** (`src/resilience.js`): D1 or KV sometimes fails for a moment. The schema check is retried three times
and, on ordinary requests, a failing check is logged and the request carries on (the tables exist). `GET` requests
are retried briefly on the server, and the widget and admin retry a `GET` twice on a network error or 5xx. Changes
(POST/PATCH/DELETE) are never retried, so nothing is saved twice. Non-essential steps never fail a change: the activity
log, a screenshot that can't be stored (the feedback is saved without it), screenshot clean-up after a withdrawal (in
the background), Ops reports and author emails. An unexpected error is a JSON message or a page with *Try again*.

## The Yondr home (hub API)

The Yondr home on overyondrdev.com shows what needs each person across the portals (overyondr-website-v1 handbook 02
"Hub API", PLATFORM.md "Hub API"). The feedback tool answers two read-only calls for it (`src/hub.js`):

- `GET /api/hub/summary`: `{ portal, role, unread, counts, needs_you }`. `needs_you` (at most 10): asset review rounds
  where the person is a named reviewer and hasn't decided (linked to the asset page), open items assigned to them,
  threads that @mention them (last 14 days, still open) and, for owners, up to 3 critical or high items waiting for an
  owner decision (`counts.decisions` has them all).
- `GET /api/hub/search?q=`: up to 8 items by title or message; admins and owners search everything, everyone else only
  items they wrote or are assigned.

Both are served **only** by the named entrypoint `Hub` (exported from `src/index.js`), which the Dev Portal Worker
reaches over a service binding with `entrypoint: "Hub"`, forwarding the person's own `yondr_session` and nothing else.
The public host answers 404 on `/api/hub/*` (no CORS either). Nothing is written.

## Security

- **Sign-in**: every request except `/widget.js`, `/brand/*`, `/robots.txt`, CORS preflights and the signed one-click
  `/unsubscribe?t=` (*Emails to people*: the HMAC token is the permission; it can only turn one optional email kind off
  for the person it names) needs a valid
  `yondr_session` (verified by `src/yondr-session.js`, an unchanged copy of
  `overyondr-website-v1/auth/src/session.js`; CI compares them). Pages redirect to the sign-in page; the API answers
  401 JSON. There is no Cloudflare Access fallback.
- **CORS**: the API echoes the request's `Origin` with `Access-Control-Allow-Credentials: true` (and `Vary: Origin`)
  only when it matches `^https://([a-z0-9-]+\.)*overyondrdev\.com$`; `http://localhost:*` / `127.0.0.1:*` only while
  running locally with `DEV_EMAIL`. Preflights from other origins get 403. The cookie is `SameSite=Lax` on
  `.overyondrdev.com`, so other sites' requests carry no cookie anyway.
- **CSRF**: every POST/PATCH/DELETE needs `X-Yondr-Feedback: 1` (a custom header, so browsers must preflight) **and**
  an allowed `Origin`. The widget and the admin send both. `PUT /api/ops/roles` also accepts
  `Origin: https://ops.overyondrdev.com` on staging (that path only), so the end-to-end tests can play Ops.
- Static files are bundled into the Worker (`public/` → `src/static.generated.js` at build), so nothing is served
  without these checks. The admin page has a strict CSP and can't be framed. Public files: `/widget.js` (5 min cache),
  `/brand/*` (30 days, `Access-Control-Allow-Origin: *` for the fonts).
- **Brand type** (Exposure and Milling from 205TF; overyondr-website-v1 handbook 13 "Brand type"): the font files are
  licensed, so they are never in this repository (`npm run check` fails on any 205TF font file). The Worker serves them
  at `/fonts/*` from the private R2 bucket `yondr-v1-licensed-fonts` (binding `YONDR_FONTS`, read only, production and
  staging), **after the sign-in**, same-origin only (no CORS, `Cross-Origin-Resource-Policy: same-origin`, `private`
  caching), for the admin dashboard, which loads `/yondr-type.css` first. `src/yondr-fonts.js` and
  `public/yondr-type.css` are unchanged copies of overyondr-website-v1 `scripts/shared/fonts.js` and `yondr-type.css`
  (CI compares). **The widget never loads them**: its CSS names the brand families first (`"Yondr Milling"`,
  `"Yondr Exposure"`), then its open-licence Fraunces and Inter Tight from `/brand/fonts/`. A page that embeds the widget
  and loads `/yondr-type.css` itself (from its own origin, behind its own sign-in) gives the widget the brand fonts,
  because `@font-face` is declared for the whole document, Shadow DOM included; every other page shows the fallbacks.
- Trust boundary: any `*.overyondrdev.com` host can call the API as the signed-in person. Only add hosts we control.
- **Ops routes** (`POST /api/ops/autofix`, `/api/ops/notify`, `GET /api/ops/health`): the shared `OPS_INGEST_TOKEN`
  (constant-time compare, 32+ characters; no token configured = closed) plus the CSRF rule on the POSTs; they change
  only what *From Ops* says. The health route reads one row and returns `{ ok, db_ms }` only.
- **Staging** (`STAGING = "1"` only): CORS for `https://staging-*.overyondrdev.com` only, the test sign-in, and
  `/__staging/`; see *Staging*. Production never has these.
- **Portals' roles** (pinned comments): the service bindings in `PORTALS` (`src/portals.js`) carry only the caller's
  own `yondr_session` (staging: and `yondr_test_session`) to the portal's role endpoint; no token exists for this.
  A failed or unknown answer means own only. Staging binds only the portals' staging twins.
- **People directory**: `DIRECTORY` (KV `yondr-directory` of yondr-auth) is bound read-only for names in *On this page*;
  only `src/people.js` reads it, `get` only (`npm run check`).

## Auto-fix in this repository

Yondr Ops can fix **objective bugs** reported with the feedback widget, and build what an **owner** asks for with
**Implement** in the feedback tool, automatically: Ops opens a GitHub issue labelled `autofix`, the `autofix.yml`
workflow lets Claude Code edit files and run `npm run check`, `npm test` and `npm run deploy:dry`, and a separate step
checks the change mechanically (at most 10 files and 200 lines; no binaries) before it opens a pull request.
`autofix-guard.yml` checks it again and tells Ops; `autofix-report.yml` tells Ops when it merged or its CI failed.

- **Never changed automatically:** sign-in, routing and security headers (`src/index.js`, `src/auth.js`, the session
  copy), CORS/CSRF (`src/http.js`), everything that talks to Ops or carries owner decisions (`src/ops.js`,
  `src/opsync.js`, `src/decisions.js`, `src/decide.js`), the browser-error redaction (`src/client-errors.js`),
  `src/ops-roles.js`, the schema and `migrations/`, staging and its fictional people, `scripts/`, `e2e/`, Wrangler/CI
  config, dependencies and the tests of those areas.
- **Nothing goes live without an owner:** each pull request waits for **Approve and publish** in Ops
  (ops.overyondrdev.com → Auto-fixes). Staging first: try the branch on staging (`npm run deploy:staging` on the
  `autofix/ops-<id>` branch) before approving; Ops asks the owner to confirm that.
- **After the merge:** the merge is not live until someone runs `npm run deploy`: Ops waits for that deployment (and
  reminds the owners), then watches the feedback tool and reverts automatically if anything breaks (a revert needs a
  deploy too).
- **Set-up (owner):** the org secrets `OPS_INGEST_TOKEN`, `ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` and the org
  variable `AUTOFIX_ACTORS` must include this repository; until then the workflow does nothing. Details, security and
  the full flow: `Overyondrdev/yondr-ops` README "Auto-fix"; the owner's rules: overyondr-website-v1
  docs/OPERATIONS.md §6.3 and handbook 07.

## Develop

```sh
npm ci
echo 'DEV_EMAIL="you@overyondr.com"' > .dev.vars    # local only; signs every request in as you
npm run dev                                          # wrangler dev --local on http://localhost:8787 (admin: /admin)
npx wrangler d1 execute yondr-feedback --local --command \
  "INSERT INTO admins (email, role, added_at) VALUES ('you@overyondr.com', 'owner', datetime('now'))"
```

Locally an `X-Dev-Email` header acts as someone else (to test roles). To try the widget on another origin, serve a
page on `http://localhost:4321` with `<script src="http://localhost:8787/widget.js" data-project="test">`. Workers AI
isn't available in local mode (the AI summary answers an error). Always `--local`; never point dev at the remote
database.

| Command | What |
| --- | --- |
| `npm run build` | Bundle `public/` into `src/static.generated.js` (also run automatically by `wrangler dev/deploy`) |
| `npm run check` | Build + syntax, Wrangler safety rules, no personal email addresses, no Squarespace hosts |
| `npm test` | Build + unit and end-to-end tests (`node --test`; D1 is stood in for by `node:sqlite`) |
| `npm run deploy:dry` | `wrangler deploy --dry-run` (prints the bundle size) |
| `npm run deploy` | check + test + `wrangler deploy` |

## Deploy

`npm run deploy` (needs Cloudflare credentials for the account). It works from Claude cloud sessions too, because the
Worker has no static assets to upload (they're bundled into the script). Bundle: about 340 KiB (160 KiB gzipped); the
free plan allows 3 MB. `wrangler deploy` replaces dashboard plain-text variables with `wrangler.jsonc`'s: keep every
variable there. Optional secrets: `OPS_INGEST_TOKEN` (the same value as on `yondr-ops`;
`npx wrangler secret put OPS_INGEST_TOKEN`), which turns on the reports to Yondr Ops and the routes Ops calls; and
`RESEND_API_KEY` (`npx wrangler secret put RESEND_API_KEY`), which turns on the emails to authors. Never set
`DEV_EMAIL` on the deployed Worker, and never either secret on staging. Deploy to staging first (`npm run
deploy:staging`, *Staging*).

First deploy (owner approval needed: new Worker and host):
1. `npm run deploy` creates `yondr-feedback` and the `feedback.overyondrdev.com` custom domain.
2. Add `feedback.overyondrdev.com` to the Access application "Yondr sites (Google sign-in)" (Bypass), and add a line
   for it to `SITES` in `overyondr-website-v1/auth/src/pages.js`.
3. In Incognito: `/admin` sends you to the sign-in page and back; `/api/me` answers 401 when signed out.

## Rollback

- Code: `npx wrangler rollback` (or Workers → yondr-feedback → Deployments → roll back), or revert the commit and
  deploy.
- Data is shared with the old website Worker and the schema change is additive, so the website's own feedback
  routes keep working until they are removed. If the website has already switched to this tool, roll back the
  website's switch-over PR to bring its `/__feedback` routes and admin back.

## Tour (admin dashboard)

The admin dashboard's tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): the UI kit's `public/yondr-tour.js` and
`yondr-tour.css` (unchanged copies of overyondr-website-v1 `scripts/shared/`, CI compares). Shown **once, on a
person's first visit** to `/admin`, tracked by login in D1 (`tour_progress`; `GET`/`POST /api/tour`, `src/tour.js`;
CSRF on `POST`); **Skip** and Escape count as seen; **Tour** in the sidebar replays it. Steps (`TOUR_STEPS` in
`public/admin.js`; step 2 opens the Inbox, then the tour returns to where it started):

| # | Who | Title | Text |
| --- | --- | --- | --- |
| 1 | everyone | Everything people sent | New feedback lands in the Inbox. Open an item to read it in full. |
| 2 | owners | Decide in one click | Implement has it built, Later parks it with a reminder, Deny closes it. |
| 2 | admins | Open an item | Reply, assign an owner or move it along. Owners make the final call. |
| 3 | everyone | See the flow | The Board shows every item by stage. Drag a card to move it on. |
| 4 | everyone | Find any item | Search by words, page or person. Press / anywhere. |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini tour
of only the new steps, once); `major: false` keeps it out of the full tour (put its text here). Staging resets empty
`tour_progress`. `e2e/tour.spec.mjs` covers it; other specs switch it off (`localStorage['yondr-tour.off']`). The
widget's own "Take the tour" (website toolbar) is the Website Review's and is unchanged.
