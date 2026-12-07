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
  assetAdmin: { email: 'bea.brand@overyondr.com', name: 'Bea Brand-admin', role: null },
  assetOwner: { email: 'oscar.owner@overyondr.com', name: 'Oscar Owner', role: 'owner' },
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
