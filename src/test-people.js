// The fictional people who exist on STAGING only (https://staging-feedback.overyondrdev.com). The staging reset
// (src/staging.js) makes Ada an owner and Ben an admin; Cy and Dee are staff (and the Asset Library's people below). The test sign-in accepts only them and the
// end-to-end tests (e2e/) act as them. They are not real people and have no Google accounts, so they can never sign in
// to the live tool. Plain JS so the Node scripts and the tests can import it too.

/** @type {Record<string, { email: string, name: string, role: 'owner' | 'admin' | null }>} */
export const TEST_PEOPLE = {
  owner: { email: 'ada.owner@overyondr.com', name: 'Ada Owner', role: 'owner' },
  admin: { email: 'ben.admin@overyondr.com', name: 'Ben Admin', role: 'admin' },
  staff: { email: 'cy.staff@overyondr.com', name: 'Cy Staff', role: null },
  other: { email: 'dee.new@overyondr.com', name: 'Dee New', role: null },
  // The Asset Library staging twin's fictional people (asset-library src/test-people.js), so its end-to-end tests can
  // pin comments as them: Val (Viewer) and Colin (Contributor) see only their own comments, Bea (Brand admin) sees
  // everyone's on the library's assets because the library says so (src/portals.js), Oscar (Owner) is an owner in both.
  assetViewer: { email: 'val.viewer@overyondr.com', name: 'Val Viewer', role: null },
  assetContributor: { email: 'colin.contrib@overyondr.com', name: 'Colin Contributor', role: null },
  assetReviewer: { email: 'rae.reviewer@overyondr.com', name: 'Rae Reviewer', role: null },
  assetAdmin: { email: 'bea.brand@overyondr.com', name: 'Bea Brand-admin', role: null },
  assetOwner: { email: 'oscar.owner@overyondr.com', name: 'Oscar Owner', role: 'owner' },
  // An owner of the Asset Library who is NOT an owner or admin here, as the real owners are on staging: the asset review
  // is tested across both tools the way they use it (owner's review, 8 Dec 2026).
  assetLibOwner: { email: 'lee.libowner@overyondr.com', name: 'Lee Library-owner', role: null },
};

export const TEST_EMAILS = Object.values(TEST_PEOPLE).map((p) => p.email);

/** The page the staging test page lives on, and its project (src/staging.js serves it). */
export const TEST_PROJECT = 'staging-test';
export const TEST_PATH = '/__staging/test-page';

// Fictional feedback for staging (POST /__staging/reset with {"seed": true}). Never real feedback.
export const TEST_ITEMS = [
  { by: 'staff', type: 'bug', priority: 'high', status: 'new', title: 'Sample: the Save button does nothing',
    message: 'Sample item (fictional). Clicking Save on the test page shows no message and nothing is saved.' },
  { by: 'other', type: 'idea', priority: 'normal', status: 'reviewing', title: 'Sample: add a search box',
    message: 'Sample item (fictional). A search box at the top of the test page would help.',
    reply: { by: 'admin', body: 'Thanks, we are looking at this (sample reply).' } },
  { by: 'staff', type: 'content', priority: 'low', status: 'done', title: 'Sample: typo in the second heading',
    message: 'Sample item (fictional). The second heading says "Secton".' },
  { by: 'other', type: 'design', priority: 'normal', status: 'new', title: 'Sample: make the first section nicer',
    message: 'Sample item (fictional). The first section looks a bit off, can we make it nicer?' },
  { by: 'staff', type: 'content', priority: 'normal', status: 'new', title: 'Sample: heading typo, already fixed',
    message: 'Sample item (fictional). The second heading said "Secton"; this one was already fixed since, for the "Still valid?" check.' },
];

// The asset review demo (POST /__staging/seed-review; README "Asset review"): fictional comments on the Asset Library
// twin's sample flyer `smprevdemo` (two pages, versions v1 and v2). Every person, comment and reaction is made up.
// x/y are 0..1 of the page; `on`: the version a comment was left on; `carry`: versions it was carried forward to.
export const REVIEW_DEMO = {
  asset: 'smprevdemo',
  label: 'Sample flyer: Review demo',
  path: '/a/smprevdemo',
  v1: 'vsmprevdemo1',
  v2: 'vsmprevdemo2',
  v3: 'vsmprevdemo3',
  current: 'v3',
  // Round 3 is In review on v3 (due in 3 days, six named reviewers with mixed decisions); rounds 1 and 2 ended in
  // Changes requested (owner's second review, 8 Dec 2026: "a system that scales … multiple complex scenarios").
  review: { by: 'assetAdmin', state: 'in_review', summary: 'Round 3: the school logo is in; check the date block, the QR code, the phone number and the footer.' },
  rounds: [
    { on: 'v1', state: 'changes_requested', by: 'assetAdmin', daysAgo: 6, summary: 'First draft: the subtitle typo, the footer colour and the logo space.',
      reviewers: { assetAdmin: 'changes_requested', assetOwner: 'changes_requested', staff: 'approved' } },
    { on: 'v2', state: 'changes_requested', by: 'assetAdmin', daysAgo: 3, summary: 'Typo fixed; the footer is still grey and the school logo is missing.',
      reviewers: { assetAdmin: 'changes_requested', assetOwner: 'approved', staff: 'approved', assetViewer: 'changes_requested' } },
    { on: 'v3', state: 'in_review', by: 'assetAdmin', dueInDays: 3,
      reviewers: { assetAdmin: 'approved', staff: 'approved', assetViewer: 'changes_requested', assetContributor: 'pending', other: 'pending', assetLibOwner: 'pending' } },
  ],
  // About 50 more fictional comments across the three rounds (generated deterministically; staging only).
  generated: { v1: 16, v2: 14, v3: 19 },
  items: [
    { key: 'headline', by: 'assetViewer', on: 'v3', page: 1, x: 0.3, y: 0.205, type: 'design', status: 'new',
      message: 'The headline sits too close to the logo. Can it have more room?',
      reactions: { assetAdmin: 1, assetOwner: 1, admin: 1 },
      replies: [{ by: 'assetAdmin', kind: 'question', body: 'Should the headline move down, or should the logo get smaller?' }] },
    { key: 'weight', by: 'assetOwner', on: 'v3', page: 1, x: 0.345, y: 0.23, type: 'design', status: 'wont_do',
      message: 'Try the lighter weight of the headline font here; it feels heavy next to the photo.',
      reason: 'We keep the standard headline weight on every school flyer, so they look like one family.', reasonBy: 'assetAdmin',
      reactions: { assetAdmin: 1, admin: -1 } },
    { key: 'clear', by: 'assetAdmin', on: 'v3', page: 1, x: 0.275, y: 0.18, type: 'design', status: 'new',
      message: 'Keep the clear space around the logo from the brand guidelines.',
      reactions: { assetOwner: 1 } },
    { key: 'date', by: 'assetContributor', on: 'v3', page: 1, x: 0.08, y: 0.66, w: 0.52, h: 0.15, type: 'content', status: 'new',
      message: 'The date and time block reads small on phones. Can it be larger?' },
    { key: 'phone', by: 'staff', on: 'v3', page: 2, x: 0.3, y: 0.835, shape: 'arrow', x2: 0.55, y2: 0.7, type: 'content', status: 'in_progress', assignee: 'assetContributor',
      message: 'Please check this phone number before it goes to print.', mentions: ['assetContributor'],
      replies: [{ by: 'assetContributor', body: 'Checking it with the events team now.' }] },
    { key: 'qr', by: 'other', on: 'v3', page: 2, x: 0.79, y: 0.8, shape: 'pen',
      points: [[0.79, 0.8], [0.86, 0.785], [0.93, 0.8], [0.95, 0.87], [0.93, 0.94], [0.86, 0.955], [0.79, 0.94], [0.77, 0.87], [0.79, 0.8]],
      type: 'design', status: 'new', assignee: 'assetViewer', message: 'The QR code is very close to the edge for print.' },
    { key: 'photo', by: 'admin', on: 'v3', page: 2, x: 0.5, y: 0.35, type: 'praise', status: 'done',
      message: 'Love the photo crop on this page.', reactions: { assetOwner: 1, assetAdmin: 1 } },
    { key: 'typo', by: 'assetViewer', on: 'v2', page: 1, x: 0.25, y: 0.33, type: 'content', status: 'done',
      message: 'Typo in the subtitle: "parnets".', replies: [{ by: 'assetAdmin', body: 'Fixed in v2. Thanks!' }] },
    { key: 'footer', by: 'assetOwner', on: 'v2', page: 2, x: 0.5, y: 0.95, type: 'design', status: 'new',
      message: 'The footer should be Lichen, not grey.' },
    { key: 'school', by: 'assetContributor', on: 'v2', page: 1, x: 0.86, y: 0.07, type: 'design', status: 'new', carry: ['v3'],
      message: 'Add the school’s logo in the top-right corner.' },
    { key: 'overall', by: 'other', on: null, type: 'idea', status: 'new',
      message: 'Overall this option feels calmer than the others.' },
  ],
};

// A second demo asset, in "Changes requested" (the Asset Library twin's `smprevdemob`, one version, two pages).
export const REVIEW_DEMO_B = {
  asset: 'smprevdemob',
  label: 'Sample flyer: Review demo (option B)',
  path: '/a/smprevdemob',
  v1: 'vsmprevdemob1',
  current: 'v1',
  review: { by: 'assetAdmin', state: 'changes_requested', summary: 'The headline and the date block need another pass.' },
  rounds: [{ on: 'v1', state: 'changes_requested', by: 'assetAdmin', daysAgo: 0, summary: 'The headline and the date block need another pass.',
    reviewers: { assetAdmin: 'changes_requested', assetOwner: 'pending' } }],
  items: [
    { key: 'b-headline', by: 'assetOwner', on: 'v1', page: 1, x: 0.4, y: 0.22, type: 'content', status: 'new', assignee: 'assetContributor',
      message: 'The headline should say who the evening is for.', reactions: { assetAdmin: 1 } },
    { key: 'b-date', by: 'assetViewer', on: 'v1', page: 1, x: 0.1, y: 0.68, w: 0.48, h: 0.13, type: 'design', status: 'in_progress', assignee: 'assetContributor',
      message: 'Make the date stand out more.' },
    { key: 'b-photo', by: 'staff', on: 'v1', page: 2, x: 0.55, y: 0.4, type: 'praise', status: 'new', message: 'Nice, friendly photo.' },
  ],
};

// The generated part of the demo: plain, fictional review comments placed around the flyer's pages.
export const DEMO_PHRASES = [
  'The kerning in this line looks loose.', 'Can this sit on the same baseline as the text beside it?', 'This green is a touch too bright on screen.',
  'More space above this block, please.', 'Is this the latest wording from the school?', 'The icon here is slightly blurred.', 'Align this with the left margin.',
  'This line breaks awkwardly on page 1.', 'Could the photo be cropped tighter?', 'Check the capitalisation here.', 'The contrast is low for small text.',
  'Should this say “carers” as well?', 'Remove the double space.', 'This feels crowded next to the button.', 'Use the brand’s rounded corners here.',
  'Make this a little larger for print.', 'The date format should match the other flyers.', 'This bullet is not aligned with the others.',
  'Can we use the shorter version of this sentence?', 'The arrow points slightly off the button.', 'Swap these two lines?', 'Lovely detail, keep it.',
];
