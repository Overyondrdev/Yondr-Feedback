/* Yondr feedback admin dashboard (feedback.overyondrdev.com/admin). Plain JS, no dependencies. */
(function () {
  'use strict';
  var API = '/api/';
  var OPS = 'https://ops.overyondrdev.com'; // Yondr Ops: auto-fix status per item
  var app = document.getElementById('app');
  var TYPES = { bug: 'Bug', design: 'Design', content: 'Copy', idea: 'Idea', question: 'Question', praise: 'Love it', other: 'Other' };
  // wont_do is shown as Denied (owner decision "Deny"); later / implementing / rejected / already_fixed: owner decisions and
  // the "Still valid?" check (src/decisions.js).
  var STATUS = { new: 'New', reviewing: 'In review', agreed: 'Agreed', planned: 'Planned', in_progress: 'In progress', implementing: 'Implementing', done: 'Done', later: 'Later',
    wont_do: 'Denied', rejected: 'Rejected', already_fixed: 'Already fixed' };
  var STATUS_COLORS = { new: '#c9d3b3', reviewing: '#f3c84b', agreed: '#8fcb63', planned: '#7aa2f0', implementing: '#4f9a2b', done: '#1c300b', later: '#d9c79a',
    wont_do: '#bdbdbd', rejected: '#9e9e9e', already_fixed: '#b7e08f' };
  var OPEN = 'new,reviewing,agreed,planned';
  var CLOSED = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
  var OWNER_STATUSES = ['wont_do', 'later', 'rejected', 'already_fixed', 'implementing'];
  // Quick filters (owner's list: New, Later, Implementing, Done, Denied, Rejected; plus the active queue and Already fixed).
  var QUICK = [[OPEN, 'Open'], ['new', 'New'], ['later', 'Later'], ['implementing', 'Implementing'], ['done', 'Done'], ['wont_do', 'Denied'], ['rejected', 'Rejected'],
    ['already_fixed', 'Already fixed'], ['', 'All']];
  var REJECT = { duplicate: 'Duplicate', spam: 'Spam', not_an_issue: 'Not an issue', cant_reproduce: 'Can’t reproduce', other: 'Other' };
  var VALIDITY = { fixed: 'Fixed', changed: 'Changed', still_valid: 'Still valid', cant_tell: 'Can’t tell' };
  var STEPS = [['queued', 'Queued'], ['building', 'Building'], ['awaiting_approval', 'Ready for your approval'], ['publishing', 'Publishing'], ['live', 'Live']];
  var PRIORITY = { low: 'Low', normal: 'Normal', high: 'High', critical: 'Critical' };
  // Known projects get a friendly name; any other project id is shown as is.
  var PROJECTS = { v1: 'V1', v2: 'V2', v3: 'Website V3', portal: 'Website (both / general)', ads: 'Ad library', requests: 'Marketing requests', cards: 'Christmas cards', assets: 'Asset Library' };
  function projectName(p) { return PROJECTS[p] || p; }
  function projectOf(i) { return i.project || i.site; }
  // A tool's own names for the types and its topics ("Which part?"), as the widget shows them (PROFILES in
  // public/widget.js; keep the two in step). The stored type is always one of TYPES.
  var PROJECT_TYPES = {
    requests: { bug: 'Something\u2019s broken', design: 'Hard to use', content: 'Wording or help', idea: 'Idea or improvement' },
    cards: { bug: 'Something\u2019s broken', design: 'Hard to use', content: 'Wording or help', idea: 'Idea or improvement' },
    ads: { bug: 'Something\u2019s broken', design: 'Hard to use', content: 'Wording or help', idea: 'Idea or improvement' },
    assets: { bug: 'Something\u2019s broken', design: 'Hard to use', content: 'Wording or help', idea: 'Idea or improvement' },
  };
  var TOPICS = {
    requests: { lists: 'Home, my requests & search', 'new-request': 'New request form', 'request-types': 'Request types & questions',
      'request-page': 'Request page & status', approvals: 'Approvals', conversation: 'Questions & comments', files: 'Files & deliverable review',
      notifications: 'Notifications & email', queue: 'Work queue', reports: 'Reports & export', admin: 'People & routing', settings: 'Settings' },
    cards: { 'my-list': 'My list', 'add-client': 'Add client / address check', 'admin-list': 'Admin list & filters', verification: 'Verification messages',
      export: 'Export', settings: 'Settings', 'digital-card': 'Digital card', other: 'Other' },
    ads: { campaigns: 'Campaigns', ads: 'Ads (browsing and details)', editor: 'Ads & copy editor (edit, upload, replace)', review: 'Review & approvals',
      downloads: 'Downloads & ad copy', files: 'Supporting files', placements: 'Placements', people: 'People & settings' },
    assets: { browse: 'Home, search & browsing', collections: 'Collections', asset: 'Asset pages & guidance', download: 'Downloads & sizes',
      fonts: 'Typography & type tester', requests: 'Asset requests', upload: 'Upload & import', review: 'Review & manage',
      insights: 'Insights', people: 'People & roles', settings: 'Settings & usage' },
  };
  function typeLabel(i) { var t = PROJECT_TYPES[projectOf(i)]; return (t && t[i.type]) || TYPES[i.type] || i.type; }
  function typePill(i) { return h('span', { class: 'pill t', title: 'Type: ' + (TYPES[i.type] || i.type), text: typeLabel(i) }); }
  function topicPill(i) { return i.topic ? h('span', { class: 'pill asset', title: 'Part of the tool', text: (TOPICS[projectOf(i)] || {})[i.topic] || i.topic }) : null; }
  function projectLabels(keys) { var o = {}; keys.forEach(function (k) { o[k] = projectName(k); }); return o; }
  /* yfb-asset:start (pure; tested by test/admin-asset-link.test.js) */
  // A link that opens the item's asset in its own tool, for tools whose assets have their own address. Built on the
  // origin of the page the feedback came from (live or staging), never a host the feedback names itself.
  var ASSET_LINKS = { assets: { host: /^(staging-)?assets\.overyondrdev\.com$/, path: function (id) { return '/a/' + encodeURIComponent(id); } } };
  function assetLinkOf(i) {
    var rule = i && i.asset && ASSET_LINKS[i.project || i.site];
    if (!rule) return null;
    var u;
    try { u = new URL(i.url); } catch (e) { return null; }
    if (u.protocol !== 'https:' || !rule.host.test(u.hostname)) return null;
    return u.origin + rule.path(String(i.asset));
  }
  // A comment pinned to an asset (README "Comments pinned to an asset"): the asset (or the page it was left on, on an
  // overyondrdev.com host) with ?comment=<id>, which opens it with that pin highlighted and its thread open.
  function pinLinkOf(i) {
    if (!i || !i.anchor || !i.id) return null;
    var base = assetLinkOf(i);
    if (!base) {
      var u;
      try { u = new URL(i.url); } catch (e) { return null; }
      if (u.protocol !== 'https:' || !/^([a-z0-9-]+\.)*overyondrdev\.com$/.test(u.hostname)) return null;
      u.hash = '';
      u.searchParams.set('comment', String(i.id));
      return u.toString();
    }
    return base + '?comment=' + encodeURIComponent(String(i.id));
  }
  /* yfb-asset:end */
  /* yfb-spot:start (pure; tested by test/admin-spot.test.js) */
  // Where the person was: the page, the section in view when they opened the feedback panel (`section`, from
  // 2026-12) and a link that opens the page there. The widget on that page reads #yfb-at=<JSON>, scrolls to the
  // element (pinned element first, then the section's id or selector, then the saved scroll position), outlines it
  // and removes the fragment. Older items have no section: scroll position only, or just the page.
  function spotOf(i) {
    var url = String(i.url || '');
    if (!/^https?:\/\//.test(url)) return { url: null, exact: false };
    var c = i.context || {}, sec = i.section || null, pin = c.pinned || null, at = {};
    if (pin && pin.selector) { at.s = pin.selector; if (pin.rect && typeof pin.rect.y === 'number') at.y = Math.max(0, pin.rect.y - 120); }
    else if (sec && (sec.id || sec.selector)) { if (sec.id) at.id = sec.id; if (sec.selector) at.s = sec.selector; }
    if (at.y == null) { var sc = (sec && sec.scroll) || c.scroll; if (sc && typeof sc.y === 'number') at.y = sc.y; }
    var base = url.split('#')[0];
    if (!at.s && !at.id && !at.y) return { url: base, exact: false };
    return { url: base + '#yfb-at=' + encodeURIComponent(JSON.stringify(at)), exact: true };
  }
  function sectionName(i) {
    var sec = i.section;
    if (!sec) return '';
    if (sec.heading) return sec.heading;
    if (sec.index && sec.count) return 'Section ' + sec.index + ' of ' + sec.count;
    return sec.id ? '#' + sec.id : '';
  }
  /* yfb-spot:end */
  function assetPill(i) { return i.asset ? h('span', { class: 'pill asset', title: 'Asset ' + i.asset, text: clipWords(i.asset_label || i.asset, 40) }) : null; }
  // "Page: Home (/, V1) · Section: How it works   Open at this spot"
  function whereLine(i) {
    var sp = spotOf(i), sec = sectionName(i);
    var page = (i.page_title ? clipWords(i.page_title, 60) + ' ' : '') + '(' + [i.path || '/', projectName(projectOf(i))].join(', ') + ')';
    return h('div', { class: 'where' }, [
      h('span', {}, [h('span', { class: 'k', text: 'Page: ' }), h('span', { text: page })]),
      sec ? h('span', {}, [h('span', { class: 'k', text: '· Section: ' }), h('b', { text: clipWords(sec, 80) })]) : null,
      i.anchor ? h('span', {}, [h('span', { class: 'k', text: '· Spot: ' }), h('b', { text: i.anchor_text || ('Page ' + (i.anchor.page || 1)) })]) : null,
      pinLinkOf(i) ? h('a', { class: 'spot', href: pinLinkOf(i), target: '_blank', rel: 'noopener', html: 'Open on the asset ' + ICONS.ext }) : null,
      !pinLinkOf(i) && sp.url ? h('a', { class: 'spot', href: sp.url, target: '_blank', rel: 'noopener', html: (sp.exact ? 'Open at this spot ' : 'Open page ') + ICONS.ext }) : null,
    ]);
  }

  // The page a comment is pinned to, drawn to scale (its width / height ratio `ar`), with the pin or the area on it.
  function spotThumb(i) {
    var a = i.anchor, ar = a.ar || 0.77, w = ar >= 1 ? 120 : Math.round(120 * ar), hh = ar >= 1 ? Math.round(120 / ar) : 120;
    var box = h('span', { class: 'spot-thumb', role: 'img', 'aria-label': i.anchor_text || 'Pinned spot' });
    box.style.width = w + 'px'; box.style.height = hh + 'px';
    if (a.w && a.h) { var ar2 = h('span', { class: 'spot-area' }); ar2.style.left = (a.x * 100) + '%'; ar2.style.top = (a.y * 100) + '%'; ar2.style.width = (a.w * 100) + '%'; ar2.style.height = (a.h * 100) + '%'; box.appendChild(ar2); }
    var dot = h('span', { class: 'spot-dot' });
    dot.style.left = ((a.w ? a.x + a.w / 2 : a.x) * 100) + '%'; dot.style.top = ((a.h ? a.y + a.h / 2 : a.y) * 100) + '%';
    box.appendChild(dot);
    var old = a.version ? h('div', { style: 'color:var(--muted)', text: 'Left on version ' + a.version }) : null;
    return h('span', { class: 'spot-row' }, [box, h('span', {}, [h('b', { text: i.anchor_text || 'Pinned' }), old,
      pinLinkOf(i) ? h('div', {}, [h('a', { href: pinLinkOf(i), target: '_blank', rel: 'noopener', html: 'Open on the asset, pin highlighted ' + ICONS.ext })]) : null])]);
  }

  var S = {
    me: null, view: (location.hash.replace('#', '') || 'overview'), items: [], stats: null, summary: null, admins: [],
    filters: { q: '', status: OPEN, type: '', project: '', topic: '', asset: '', priority: '', assignee: '', sort: 'new' },
    openId: null, detail: null, lastSync: null, internal: false, generating: false, panel: null, busy: null,
    errors: null, errorFilters: { project: '', days: '7' },
  };

  // ------------------------------------------------------------- helpers
  // Reads (GET) are retried twice on a network error or a 5xx, so a brief hiccup doesn't show an error; changes are
  // sent once (a retry could apply them twice).
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var tries = method === 'GET' ? 3 : 1;
    function attempt(i) {
      return fetch(API + path, {
        method: method, credentials: 'same-origin',
        // Every change carries X-Yondr-Feedback: 1 (the API's CSRF check).
        headers: Object.assign(opts.body ? { 'content-type': 'application/json' } : {}, method !== 'GET' ? { 'x-yondr-feedback': '1' } : {}),
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      }).then(function (r) {
        if (r.status >= 500 && i < tries) return later(i);
        return r;
      }, function () {
        if (i < tries) return later(i);
        var e = new Error('Can\'t reach the feedback tool. Check your connection and try again.'); e.status = 0; throw e;
      });
    }
    function later(i) { return new Promise(function (res) { setTimeout(res, 400 * i); }).then(function () { return attempt(i + 1); }); }
    return attempt(1).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'Request failed'); e.status = r.status; throw e; } return d; });
    });
  }
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
    });
    (kids || []).forEach(function (c) { if (c != null && c !== false) e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return e;
  }
  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago'; if (s < 604800) return Math.floor(s / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function name(email) { return (email || '').split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); }); }
  // Google photo, else first and last initials (UI kit yondr-avatar.js); the directory name wins over the address.
  function avatar(email, size) {
    var e = String(email || '').toLowerCase();
    if (!window.YondrAvatar) return h('span', { class: 'y-av y-av--' + (size || 'sm'), title: e, 'aria-hidden': 'true' });
    var el = window.YondrAvatar.el(e, { name: (DIR[e] && DIR[e].name) || name(e), size: size || 'md' });
    el.title = e;
    return el;
  }
  // Person fields use the shared Yondr people picker (auth.overyondrdev.com/people-picker.js, loaded by admin.html;
  // overyondr-website-v1 docs/PLATFORM.md §8): type a letter or two, pick from at most 6 people. Without it (signed
  // out of the directory, offline) the field still works as a plain email input.
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // While the picker is highlighting someone, Enter picks that person instead of submitting.
  function pickerOpen(input) { return input.getAttribute('aria-expanded') === 'true' && !!input.getAttribute('aria-activedescendant'); }
  // A person field that commits on pick, on a typed full email, or on clearing it (onCommit(null)).
  function personInput(attrs, value, onCommit) {
    var input = h('input', Object.assign({ class: 'input person-input', type: 'email', 'data-people': true, autocomplete: 'off', spellcheck: 'false', value: value || '' }, attrs));
    var last = (value || '').toLowerCase();
    function commit() {
      var v = input.value.trim().toLowerCase();
      if (v === last) return;
      if (v && !EMAIL_RE.test(v)) return;            // half-typed: wait for a pick or a full address
      last = v; onCommit(v || null);
    }
    input.addEventListener('change', commit);
    input.addEventListener('blur', function () { if (input.value.trim() && !EMAIL_RE.test(input.value.trim())) input.value = last; });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !pickerOpen(input)) { e.preventDefault(); commit(); } });
    return input;
  }
  // Real names and titles from the Yondr directory (auth.overyondrdev.com), for People & access. One lookup per render
  // for addresses not seen yet; unknown people and a failed call keep the label made from the email.
  var PEOPLE_LOOKUP = 'https://auth.overyondrdev.com/api/people/lookup?emails=';
  var DIR = {};
  function lookupPeople(emails) {
    var want = emails.filter(function (e, k) { return e && !(e in DIR) && emails.indexOf(e) === k; }).slice(0, 100);
    if (!want.length) return Promise.resolve(DIR);
    return fetch(PEOPLE_LOOKUP + encodeURIComponent(want.join(',')), { credentials: 'include', headers: { accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('lookup ' + r.status); return r.json(); })
      .then(function (d) {
        want.forEach(function (e) { DIR[e] = null; });
        ((d && d.people) || []).forEach(function (p) { if (p && p.email && p.name) DIR[String(p.email).toLowerCase()] = { name: p.name, title: p.title || '' }; });
        return DIR;
      })
      .catch(function () { return DIR; }); // not cached: the next render tries again
  }
  // Fill in directory names on rows rendered with data-email (an avatar, .pn name and .ps secondary text).
  function applyDirectory(root) {
    lookupPeople(Array.prototype.map.call(root.querySelectorAll('[data-email]'), function (r) { return r.getAttribute('data-email'); })).then(function () {
      if (!root.isConnected) return;
      root.querySelectorAll('[data-email]').forEach(function (row) {
        var email = row.getAttribute('data-email'), p = DIR[email];
        if (!p) return;
        var av = row.querySelector('[data-y-av]'); if (av) { av.setAttribute('data-y-name', p.name); window.YondrAvatar.paint(row); }
        var pn = row.querySelector('.pn'); if (pn) pn.textContent = p.name;
        var ps = row.querySelector('.ps'); if (ps) ps.textContent = p.title ? p.title + ' · ' + email : email;
      });
    });
  }
  function statusPill(s) { return h('span', { class: 'pill s-' + s, text: STATUS[s] || s }); }
  function prioDot(p) { return h('span', { class: 'prio p-' + p, title: PRIORITY[p] + ' priority' }); }
  var MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';
  // Shorten at a word boundary, with an ellipsis, instead of cutting a word in half.
  function clipWords(t, n) {
    t = String(t || '');
    if (t.length <= n) return t;
    var cut = t.slice(0, n), sp = cut.lastIndexOf(' ');
    return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:–—-]+$/, '') + '…';
  }
  // Re-rendering replaces the DOM; put keyboard focus back on the same control afterwards.
  function keepFocus(container, fn) {
    var a = document.activeElement, idx = -1;
    var sel = 'button, a[href], input, select, textarea, [tabindex="0"]';
    if (container && a && container.contains(a)) idx = [].indexOf.call(container.querySelectorAll(sel), a);
    fn();
    if (idx > -1 && container && document.body.contains(container)) {
      var t = container.querySelectorAll(sel)[idx];
      if (t) t.focus({ preventScroll: true });
    }
  }
  // Enter / Space on a clickable non-button element (role=button).
  function activate(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }
  function toast(msg) { var t = h('div', { class: 'toast', role: 'status', text: msg }); document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2600); }
  var ICONS = {
    overview: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
    inbox: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/></svg>',
    board: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/></svg>',
    themes: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
    people: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17.5" cy="9" r="2.5"/><path d="M16.5 14.2A5 5 0 0 1 21.5 19"/></svg>',
    errors: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.5 20h19z"/><path d="M12 10v4M12 17h.01"/></svg>',
    download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"/></svg>',
    spark: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/></svg>',
    close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    up: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11l5-5 5 5M12 6v13"/></svg>',
    down: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 13l5 5 5-5M12 18V5"/></svg>',
    ext: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
    chat: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>',
    arrow: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    x: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    img: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>',
  };

  // ------------------------------------------------------------- data
  function query() {
    var f = S.filters, p = ['scope=all', 'sort=' + f.sort];
    ['q', 'status', 'type', 'project', 'topic', 'priority', 'assignee'].forEach(function (k) { if (f[k]) p.push(k + '=' + encodeURIComponent(f[k])); });
    // '__none__' = feedback on pages, not on a specific asset.
    if (f.asset) p.push('asset=' + (f.asset === '__none__' ? '' : encodeURIComponent(f.asset)));
    return 'feedback?' + p.join('&');
  }
  // Only the newest request's answer is used: a slow refresh can't put back items a newer filter has hidden.
  var itemsSeq = 0;
  function loadItems() { var n = ++itemsSeq; return api(query()).then(function (d) { if (n === itemsSeq) S.items = d.items; }); }
  function loadAll() {
    return Promise.all([loadItems(), loadAllItems().catch(function () { S.all = S.all || null; }), api('stats').then(function (d) { S.stats = d; }), api('summary').then(function (d) { S.summary = d.summary; }),
      api('admins').then(function (d) { S.admins = d.admins; }), loadErrors(),
      api('settings').then(function (d) { S.settings = d; }).catch(function () { S.settings = null; })]).then(function () { S.lastSync = new Date(); });
  }
  function loadErrors() {
    var f = S.errorFilters, p = ['days=' + encodeURIComponent(f.days)];
    if (f.project) p.push('project=' + encodeURIComponent(f.project));
    // Older Workers have no /api/client-errors yet: show the tab empty rather than failing the dashboard.
    return api('client-errors?' + p.join('&')).then(function (d) { S.errors = d; }).catch(function () { S.errors = { items: [], byProject: [], days: +f.days }; });
  }
  function loadDetail(id) { return api('feedback/' + id).then(function (d) { S.detail = d; }); }

  // ------------------------------------------------------------- the tour (yondr-tour.js, handbook 13 "Tours")
  // Once on a person's first visit, tracked by login (/api/tour); "Tour" in the sidebar replays it. Step 2 opens the
  // Inbox; the tour comes back to the page it started on. A new step: since: TOUR_VERSION + 1, then bump TOUR_VERSION
  // (people who saw the tour get a mini tour of the new steps once); major: false keeps it out of the full tour (README).
  var TOUR_VERSION = 1, tour = null, tourFrom = null;
  function toInbox() { if (S.view !== 'inbox') go('inbox'); return true; }
  var TOUR_STEPS = [
    { id: 'inbox', target: '[data-y-id="inbox"]', title: 'Everything people sent', body: 'New feedback lands in the Inbox. Open an item to read it in full.', since: 1 },
    { id: 'decide', target: '.row-decide', before: toInbox, roles: ['owner'], title: 'Decide in one click', body: 'Implement has it built, Later parks it with a reminder, Deny closes it.', since: 1 },
    { id: 'open', target: '.itw', before: toInbox, roles: ['admin'], title: 'Open an item', body: 'Reply, assign an owner or move it along. Owners make the final call.', since: 1 },
    { id: 'board', target: '[data-y-id="board"]', title: 'See the flow', body: 'The Board shows every item by stage. Drag a card to move it on.', since: 1 },
    { id: 'search', target: '.y-sb-search', title: 'Find any item', body: 'Search by words, page or person. Press / anywhere.', since: 1 },
  ];
  function startTourOnce() {
    if (tour || !window.YondrTour) return;
    tour = window.YondrTour.create({
      id: 'feedback', version: TOUR_VERSION, steps: TOUR_STEPS, user: S.me.email, roles: [S.me.role === 'owner' ? 'owner' : 'admin'],
      api: '/api/tour', headers: { 'x-yondr-feedback': '1' },
      onOpen: function () { tourFrom = S.view; },
      onClose: function () { if (tourFrom && S.view !== tourFrom) go(tourFrom); tourFrom = null; },
    });
    if (!S.openId) tour.auto();
  }

  // ------------------------------------------------------------- shell
  function boot() {
    api('me').then(function (me) {
      S.me = me;
      if (!me.isAdmin) return denied();
      return loadAll().then(function () {
        var m = /^item-(\d+)$/.exec(S.view);
        if (m) { S.view = 'inbox'; openItem(parseInt(m[1], 10)); }
        // The parked-feedback reminder from Yondr Ops links to #later.
        if (S.view === 'later') { S.view = 'inbox'; S.filters.status = 'later'; return loadItems().then(render); }
        render();
        startTourOnce();
        // Every 30 seconds while the tab is visible; a hidden tab doesn't refresh and catches up when it's shown again.
        setInterval(function () { if (!document.hidden) sync(); }, 30000);
        // While an item is being built, its progress refreshes every 8 seconds (Queued → Building → Ready → Live).
        setInterval(function () { if (S.openId && S.detail && !S.busy && ['queued', 'building', 'awaiting_approval', 'publishing'].indexOf(S.detail.item.implement_state) >= 0) sync(); }, 8000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) sync(); });
      });
    }).catch(function (e) {
      app.innerHTML = '';
      app.appendChild(h('div', { class: 'denied' }, [h('div', {}, [h('img', { src: '/brand/yondr-lichen.svg', alt: 'Yondr', width: 110 }),
        h('h1', { text: 'Something went wrong' }), h('p', { text: e.message }),
        h('div', { class: 'err-actions' }, [h('button', { class: 'btn lichen', type: 'button', text: 'Try again', onclick: function () { location.reload(); } }),
          h('a', { class: 'btn', href: 'https://overyondrdev.com/', text: 'Back to the website preview' })])])]));
    });
  }
  function sync() {
    var before = S.openId && S.detail ? JSON.stringify(S.detail) : null;
    loadAll().then(function () {
      if (S.openId) return loadDetail(S.openId);
    }).then(function () {
      renderMain(true);
      // Only redraw the open item when something in it changed (a redraw resets dropdowns, folds and selection).
      if (S.openId && !S.busy && JSON.stringify(S.detail) !== before) renderDrawer(true);
    }).catch(function () {});
  }
  function denied() {
    app.innerHTML = '';
    app.appendChild(h('div', { class: 'denied' }, [h('div', {}, [
      h('img', { src: '/brand/yondr-lichen.svg', alt: 'Yondr', width: 110 }),
      h('h1', { text: 'Admins only' }),
      h('p', { text: 'You’re signed in as ' + S.me.email + ', which doesn’t have access to the feedback dashboard yet. Ask an existing admin to add you under People & access.' }),
      h('a', { class: 'btn lichen', href: 'https://overyondrdev.com/', text: 'Back to the website preview' }),
    ])]));
  }

  // The sidebar (UI kit, handbook 13 "UI kit"): drawn once, then each view only redraws <main>. Same sections as
  // before; the Inbox count is the open items. The logo goes to the Dev Portal (all portals), the label to Overview.
  var mainEl, shell = null, navItems = null;
  var VIEWS = [['overview', 'Overview', 'home'], ['inbox', 'Inbox', 'inbox'], ['board', 'Board', 'board'], ['themes', 'Themes & summary', 'sparkle'], ['report', 'Report & plan', 'file'],
    ['errors', 'Errors', 'pulse'], ['people', 'People & access', 'users']];
  function openCountNow() {
    return S.stats ? Object.keys(S.stats.byStatus).filter(function (k) { return CLOSED.indexOf(k) < 0; }).reduce(function (a, k) { return a + S.stats.byStatus[k]; }, 0) : 0;
  }
  function render() {
    if (!shell) {
      app.innerHTML = '';
      var aside = h('aside', { class: 'y-sb', id: 'y-sidebar', 'aria-label': 'Main' });
      mainEl = h('main', { class: 'main', id: 'main' });
      app.appendChild(h('div', { class: 'y-shell' }, [aside, h('div', { class: 'y-main' }, [mainEl])]));
      var n = openCountNow();
      navItems = VIEWS.map(function (v) {
        return { id: v[0], label: v[1], icon: v[2], href: '#' + v[0], count: v[0] === 'inbox' ? n : null, countLabel: n + ' open' };
      });
      shell = window.YondrShell.mount({
        tool: 'Feedback', toolIcon: 'feedback', home: '#overview', user: S.me.email,
        logo: { light: '/brand/yondr-dark-green.svg', dark: '/brand/yondr-off-white.svg' },
        search: { label: 'Search feedback', kbd: '/', onClick: function () { setTimeout(focusSearch, 0); } },
        groups: [{ items: navItems }],
        foot: [{ id: 'tour', label: 'Tour', icon: 'help', onClick: function () { shell.closeDrawer(); if (tour) tour.start(); } },
          { id: 'portals', label: 'All portals', icon: 'grid', href: 'https://overyondrdev.com/' },
          { id: 'signout', label: 'Sign out', icon: 'signout', href: 'https://auth.overyondrdev.com/logout?return=' + encodeURIComponent(location.origin + '/admin') }],
        me: { email: S.me.email, name: S.me.name || name(S.me.email), role: 'Feedback admin', href: '/email' }, // your profile, with Email settings
        active: S.view,
        onSelect: function (it, e) {
          if (!it || !VIEWS.some(function (v) { return v[0] === it.id; })) return;
          e.preventDefault(); go(it.id);
        },
      });
      var tool = document.querySelector('.y-sb .y-sb-tool');
      if (tool) tool.addEventListener('click', function (e) { e.preventDefault(); shell.closeDrawer(); go('overview'); });
      window.YondrAvatar.load().catch(function () {});
      // "/" jumps to the search, as the sidebar says (not while typing).
      document.addEventListener('keydown', function (e) {
        if (e.key === '/' && !e.ctrlKey && !e.metaKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !e.target.isContentEditable) { e.preventDefault(); focusSearch(); }
      });
    } else {
      shell.setActive(S.view);
    }
    var c = openCountNow();
    navItems[1].countLabel = c + ' open';
    shell.setCount('inbox', c);
    renderMain();
  }
  function focusSearch() {
    if (S.view !== 'inbox') go('inbox');
    var s1 = mainEl && mainEl.querySelector('.search');
    if (s1) s1.focus();
  }
  function go(view) { S.view = view; history.replaceState(null, '', '#' + view); render(); window.scrollTo(0, 0); }
  function head(title, sub, actions) {
    return h('div', { class: 'page-head' }, [
      h('div', {}, [h('h1', { text: title }), sub ? h('p', { text: sub }) : null]),
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, [
        h('span', { class: 'live', title: 'Refreshes every 30 seconds' }, [h('i'), 'Live · ' + (S.lastSync ? ago(S.lastSync.toISOString()) : '')]),
      ].concat(actions || [])),
    ]);
  }
  function renderMain(soft) {
    if (!mainEl) return;
    var y = window.scrollY;
    keepFocus(mainEl, function () {
      mainEl.innerHTML = '';
      // Only known views: S.view comes from the URL hash, so it is matched against fixed names, never used as a key.
      switch (S.view) {
        case 'inbox': inbox(); break;
        case 'board': board(); break;
        case 'themes': themes(); break;
        case 'report': report(); break;
        case 'errors': errors(); break;
        case 'people': people(); break;
        default: overview();
      }
    });
    if (soft) window.scrollTo(0, y);
  }

  // ------------------------------------------------------------- overview
  // ---- the Overview's four cards (owner, 25 Dec 2026)
  var LAST_VISIT_KEY = 'yfb.lastVisit';
  // "Your last visit" = the start of the previous visit: a reload within an hour keeps the same baseline.
  var lastVisit = (function () {
    try {
      var seen = localStorage.getItem(LAST_VISIT_KEY), base = localStorage.getItem(LAST_VISIT_KEY + '.base'), now = Date.now();
      if (!seen || now - Date.parse(seen) > 36e5) { base = seen; localStorage.setItem(LAST_VISIT_KEY + '.base', base || ''); }
      localStorage.setItem(LAST_VISIT_KEY, new Date(now).toISOString());
      return base || null;
    } catch (e) { return null; }
  })();
  function placeOf(i) { return projectName(projectOf(i)) + ' \u00b7 ' + (i.asset ? (i.asset_label || i.asset) : (i.path || '/')); }
  function age(iso) { return ago(iso).replace(/ ago$/, ''); }
  var OV = { tab: null, lastId: null, sx: {} }; // the Overview's open tab, the item you last opened, each tab's sideways scroll
  // Opening an item from the Overview remembers where you were; closing it brings you back there with the item ringed
  // and tagged Last opened (owner, 25 Dec 2026: "the same idea when I open a ticket and then come back").
  function ovOpen(id, el) {
    OV.lastId = id;
    var list = el && el.closest('.ov-list');
    if (list) OV.sx[OV.tab] = list.scrollLeft;
    openItem(id);
  }
  function pulse(all) {
    var now = Date.now(), WEEK = 7 * 864e5;
    var isOpen = function (i) { return CLOSED.indexOf(i.status) < 0; };
    var open = all.filter(isOpen);
    var newWeek = all.filter(function (i) { return now - Date.parse(i.created_at) < WEEK; });
    var closedWeek = all.filter(function (i) { return !isOpen(i) && now - Date.parse(i.updated_at || i.created_at) < WEEK; });
    // Open a week ago: left before then, and either still open or closed since (the close time is the last update).
    var openThen = all.filter(function (i) { return now - Date.parse(i.created_at) >= WEEK && (isOpen(i) || now - Date.parse(i.updated_at || i.created_at) < WEEK); }).length;
    var line = h('p', { class: 'pulse-line' }, [h('b', { text: newWeek.length + ' new' }), ' this week, ', h('b', { text: closedWeek.length + ' closed' }), '. Open: ',
      h('b', { text: String(open.length) }), openThen !== open.length ? ' (' + openThen + ' a week ago)' : '', '.']);
    // 1. Needs attention
    var att = open.filter(kmAttention).sort(function (a, b) { return kmRank(a) - kmRank(b) || String(b.created_at).localeCompare(String(a.created_at)); });
    // 2. Waiting on you: decisions only an admin/owner makes.
    var waits = open.filter(function (i) {
      return (i.priority === 'critical' && !i.priority_confirmed_at) || i.implement_state === 'awaiting_approval' || i.implement_state === 'questions' || i.implement_state === 'changed';
    });
    var waitWhy = function (i) {
      return i.implement_state === 'awaiting_approval' ? 'Fix ready for your approval' : i.implement_state === 'questions' ? 'Answer the builder\u2019s questions'
        : i.implement_state === 'changed' ? 'Page changed: your call' : 'Confirm it\u2019s critical';
    };
    // 3. New since your last visit (or the last 7 days the first time).
    var since = lastVisit ? Date.parse(lastVisit) : now - WEEK;
    var fresh = all.filter(function (i) { return Date.parse(i.created_at) > since; }).sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
    // 4. Where it comes from: the three places with the most open feedback, with what most of it is about.
    var places = {};
    open.forEach(function (i) { var k = placeOf(i); (places[k] = places[k] || []).push(i); });
    var themes = (S.summary && S.summary.content && S.summary.content.themes) || [];
    var topPlacesFor = function (keys) { return keys.map(function (k) {
      var ids = places[k].map(function (i) { return i.id; });
      var best = null, bestN = 0;
      themes.forEach(function (t) { var n = (t.item_ids || []).filter(function (x) { return ids.indexOf(x) >= 0; }).length; if (n > bestN) { best = t; bestN = n; } });
      var types = {}; places[k].forEach(function (i) { types[i.type] = (types[i.type] || 0) + 1; });
      var order = Object.keys(types).sort(function (a, b) { return types[b] - types[a]; });
      var lab = function (t) { return String(TYPES[t] || t).toLowerCase(); };
      // "Mostly bugs" only when one kind is more than half; otherwise the two most common ("Design and copy").
      var about = types[order[0]] * 2 > places[k].length ? 'Mostly ' + lab(order[0])
        : order.length > 1 ? (TYPES[order[0]] || order[0]) + ' and ' + lab(order[1]) : (TYPES[order[0]] || order[0]);
      return { label: k, items: places[k], about: best ? best.title : about };
    }); };
    var row = function (i, meta) {
      var last = OV.lastId === i.id; // back from the item: where you were (owner, 25 Dec 2026)
      return h('li', {}, [h('button', { type: 'button', class: 'pc-row' + (last ? ' km-last' : ''), 'data-id': i.id, 'aria-description': last ? 'Last opened' : null,
        onclick: function (e) { ovOpen(i.id, e.currentTarget); } }, [last ? h('span', { class: 'km-lasttag pc-lasttag', text: 'Last opened' }) : null,
        h('span', { class: 'pc-t' }, [kmCritical(i) ? h('span', { class: 'km-prio km-prio-critical', text: 'Critical' }) : i.priority === 'critical' ? h('span', { class: 'km-prio km-prio-check', text: 'Critical?' }) : i.priority === 'high' ? h('span', { class: 'km-prio km-prio-high', text: 'High' }) : null,
          clipWords(i.title || i.message, 90)]),
        h('span', { class: 'pc-m', text: meta(i) })])]);
    };
    // Owner, 25 Dec 2026: "all four … can be a single popup with different tabs". One card, four tabs; the open tab lists
    // up to six items (places for Where it comes from) and See all opens the items dialog. The tab you last chose is kept.
    // Two rows that scroll sideways when there are more (owner, 25 Dec 2026: "make it two rows and side scrolling for added issues").
    var SHOW = 60;
    var tabs = [
      { k: 'att', label: 'Needs attention', n: att.length, hint: 'Critical or high, or no change for 2 weeks', empty: 'Nothing urgent. Good.',
        list: att, meta: function (i) { return placeOf(i) + ' \u00b7 ' + (kmStale(i) ? 'no change for ' + kmAge(i) : age(i.created_at)); } },
      { k: 'wait', label: 'Waiting on you', n: waits.length, hint: 'Decisions only an admin can make', empty: 'Nothing waiting on you.',
        list: waits, meta: function (i) { return waitWhy(i) + ' \u00b7 ' + placeOf(i); } },
      { k: 'new', label: lastVisit ? 'New since your last visit' : 'New this week', n: fresh.length, hint: lastVisit ? 'Since ' + checkedOn(lastVisit) : 'The last 7 days', empty: 'Nothing new since you last looked.',
        list: fresh, meta: function (i) { return name(i.author_email) + ' \u00b7 ' + placeOf(i) + ' \u00b7 ' + age(i.created_at); } },
      { k: 'where', label: 'Where it comes from', n: Object.keys(places).length, hint: 'Places with the most open feedback', empty: 'No open feedback.', places: true },
    ];
    var saved = null; try { saved = localStorage.getItem('yfb.overviewTab'); } catch (e) { /* private mode */ }
    if (!OV.tab) OV.tab = tabs.some(function (t) { return t.k === saved; }) ? saved : waits.length ? 'wait' : 'att';
    var panel = h('div', { class: 'ov-panel', role: 'tabpanel', id: 'ov-panel', tabindex: '0' });
    var bar = h('div', { class: 'ov-tabs', role: 'tablist', 'aria-label': 'Feedback at a glance' });
    function draw() {
      var t = tabs.filter(function (x) { return x.k === OV.tab; })[0];
      [].forEach.call(bar.children, function (b) { var on = b.dataset.k === OV.tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
      panel.setAttribute('aria-labelledby', 'ov-tab-' + t.k);
      panel.innerHTML = '';
      panel.appendChild(h('p', { class: 'pc-hint', text: t.hint }));
      if (t.places) {
        var all3 = Object.keys(places).sort(function (a, b) { return places[b].length - places[a].length; }).slice(0, SHOW);
        var list3;
        var top = topPlacesFor(all3);
        panel.appendChild(top.length ? scroller(list3 = h('ul', { class: 'pc-list ov-list' }, top.map(function (pl) {
          return h('li', {}, [h('button', { type: 'button', class: 'pc-row', onclick: function () { idsModal(pl.label, pl.items.map(function (i) { return i.id; })); } }, [
            h('span', { class: 'pc-t' }, [h('span', { class: 'pc-count', text: String(pl.items.length) }), pl.label]), h('span', { class: 'pc-m', text: pl.about })])]);
        }))) : h('p', { class: 'pc-empty', text: t.empty }));
        return;
      }
      panel.appendChild(t.list.length ? scroller(h('ul', { class: 'pc-list ov-list' }, t.list.slice(0, SHOW).map(function (i) { return row(i, t.meta); }))) : h('p', { class: 'pc-empty', text: t.empty }));
      if (t.n > 4) panel.appendChild(h('button', { type: 'button', class: 'btn ghost sm pc-all', text: 'See all ' + t.n, onclick: function () { idsModal(t.label, t.list.map(function (i) { return i.id; })); } }));
    }
    // The list scrolls sideways (two rows); arrows appear only when it overflows and disable at the ends.
    function scroller(ul) {
      ul.setAttribute('tabindex', '0'); ul.setAttribute('aria-label', 'Items: scroll sideways for more');
      var step = function (d) { ul.scrollBy({ left: d * Math.max(260, ul.clientWidth * 0.85), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
      var prev = h('button', { type: 'button', class: 'btn ghost ov-arrow', 'aria-label': 'Scroll left', html: '\u2039', onclick: function () { step(-1); } });
      var next = h('button', { type: 'button', class: 'btn ghost ov-arrow', 'aria-label': 'Scroll right', html: '\u203a', onclick: function () { step(1); } });
      var ctl = h('div', { class: 'ov-ctl' }, [prev, next]);
      var upd = function () { var over = ul.scrollWidth > ul.clientWidth + 4; ctl.hidden = !over; prev.disabled = ul.scrollLeft < 4; next.disabled = ul.scrollLeft + ul.clientWidth >= ul.scrollWidth - 4; };
      ul.addEventListener('scroll', function () { OV.sx[OV.tab] = ul.scrollLeft; upd(); }, { passive: true });
      var tabNow = OV.tab;
      setTimeout(function () {
        if (OV.tab !== tabNow) return;
        ul.scrollLeft = OV.sx[tabNow] || 0;
        var lastEl = ul.querySelector('.km-last');
        if (lastEl) { var r = lastEl.getBoundingClientRect(), u = ul.getBoundingClientRect(); if (r.left < u.left || r.right > u.right) ul.scrollLeft += (r.left < u.left ? r.left - u.left - 8 : r.right - u.right + 8); }
        upd();
      }, 0);
      window.addEventListener('resize', upd);
      return h('div', { class: 'ov-scroll' }, [ul, ctl]);
    }
    tabs.forEach(function (t, k) {
      bar.appendChild(h('button', { type: 'button', role: 'tab', id: 'ov-tab-' + t.k, class: 'ov-tab' + (t.k === 'att' && t.n ? ' is-alert' : ''), 'data-k': t.k, 'aria-controls': 'ov-panel',
        onclick: function () { OV.tab = t.k; try { localStorage.setItem('yfb.overviewTab', t.k); } catch (e) { /* ignore */ } draw(); },
        onkeydown: function (e) {
          var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
          e.preventDefault(); var nx = tabs[(k + d + tabs.length) % tabs.length]; OV.tab = nx.k; draw(); bar.querySelector('[data-k="' + nx.k + '"]').focus();
        } }, [h('span', { text: t.label }), h('span', { class: 'ov-n', text: String(t.n) })]));
    });
    draw();
    return h('div', { class: 'pulse' }, [line, h('section', { class: 'card ov', 'aria-label': 'Feedback at a glance' }, [bar, panel])]);
  }
  function overview() {
    var st = S.stats;
    var open = Object.keys(st.byStatus).filter(function (k) { return CLOSED.indexOf(k) < 0; }).reduce(function (a, k) { return a + st.byStatus[k]; }, 0);
    var week = st.byDay.filter(function (d) { return (Date.now() - new Date(d.k).getTime()) < 7 * 864e5; }).reduce(function (a, d) { return a + d.n; }, 0);
    // High / critical open: from the whole list (not the inbox's current filter), open only, as the label says.
    var urgent = S.all ? S.all.filter(function (i) { return (i.priority === 'critical' || i.priority === 'high') && CLOSED.indexOf(i.status) < 0; }).length
      : S.items.filter(function (i) { return i.priority === 'critical' || i.priority === 'high'; }).length;
    mainEl.appendChild(head('Overview', 'Everything the team has said about the Yondr website and tools, in one place.', [
      h('a', { class: 'btn', href: API + 'export.csv', html: ICONS.download + ' Export CSV' }),
    ]));
    // Owner, 25 Dec 2026: "the main modals seem repetitive and not representative of the actual feedback". Four cards
    // that show the feedback itself (what needs attention, what waits on you, what's new, where it comes from), under one
    // line of trend. Each opens the items dialog with exactly those items.
    if (S.all) mainEl.appendChild(pulse(S.all));
    else mainEl.appendChild(h('div', { class: 'grid kpis' }, [
      kpi(st.total, 'Total feedback', true, 'total'), kpi(open, 'Open', false, 'open'), kpi(week, 'Last 7 days', false, 'week'), kpi(urgent, 'High / critical open', false, 'urgent'),
    ]));
    if (!st.total) {
      mainEl.appendChild(h('div', { class: 'card empty' }, [h('h3', { text: 'No feedback yet' }),
        h('p', { text: 'Feedback sent from the widget on any site or tool that embeds it (V1, V2, the ad library, …) will appear here.' })]));
      return;
    }
    // AI summary preview
    var sum = S.summary;
    var sumCard = h('div', { class: 'card summary', style: 'margin-bottom:16px' }, [
      h('h2', {}, ['What matters most', h('button', { class: 'btn lichen', type: 'button', html: ICONS.spark + (S.generating ? ' Summarising…' : sum ? ' Refresh' : ' Summarise'), disabled: S.generating, onclick: generate })]),
    ]);
    if (sum) {
      sumCard.appendChild(h('p', { class: 'headline', text: sum.content.headline || '' }));
      var th = h('div', { class: 'grid three' });
      (sum.content.themes || []).slice(0, 3).forEach(function (t) { th.appendChild(themeCard(t)); });
      sumCard.appendChild(th);
      sumCard.appendChild(h('p', { class: 'meta', style: 'margin:14px 0 0' }, [
        'Based on ' + sum.item_count + ' open items · ' + ago(sum.created_at) + ' by ' + name(sum.created_by) + ' · ',
        h('a', { href: '#themes', style: 'color:var(--l)', onclick: function (e) { e.preventDefault(); go('themes'); }, html: 'See all themes ' + ICONS.arrow }), ' · ',
        h('a', { href: '#report', style: 'color:var(--l)', onclick: function (e) { e.preventDefault(); go('report'); }, html: 'Full report and action plan ' + ICONS.arrow }),
      ]));
    } else {
      sumCard.appendChild(h('p', { class: 'meta', text: 'Generate an AI summary to group feedback into themes, rank them by impact and suggest next steps.' }));
    }
    mainEl.appendChild(sumCard);

    // Below What matters most (owner, 25 Dec 2026: "not formatted well … taking up unnecessary space … needs to be
    // rethought"). Two compact panels that answer questions you act on, and the activity feed folded away. By project,
    // pages and the pipeline bar repeated the tabs above, so they are gone.
    if (S.all) mainEl.appendChild(overviewHealth(S.all, st));
  }
  function overviewHealth(all, st) {
    var now = Date.now(), DAY = 864e5, WEEK = 7 * DAY;
    var isOpen = function (i) { return CLOSED.indexOf(i.status) < 0; };
    var open = all.filter(isOpen), closed = all.filter(function (i) { return !isOpen(i); });
    // 1. Are we keeping up? New vs closed per week, last 8 weeks (closed = its last update).
    var weeks = [];
    for (var w = 7; w >= 0; w--) {
      var from = now - (w + 1) * WEEK, to = now - w * WEEK;
      weeks.push({ label: w === 0 ? 'This week' : w === 1 ? 'Last week' : w + ' weeks ago',
        n: all.filter(function (i) { var t = Date.parse(i.created_at); return t >= from && t < to; }).length,
        c: closed.filter(function (i) { var t = Date.parse(i.updated_at || i.created_at); return t >= from && t < to; }).length });
    }
    var max = Math.max.apply(null, weeks.map(function (x) { return Math.max(x.n, x.c); }).concat([1]));
    var chart = h('div', { class: 'kp-chart', role: 'img', 'aria-label': 'New and closed per week, last 8 weeks: ' + weeks.map(function (x) { return x.label + ' ' + x.n + ' new, ' + x.c + ' closed'; }).join('; ') },
      weeks.map(function (x) {
        return h('div', { class: 'kp-wk', title: x.label + ': ' + x.n + ' new, ' + x.c + ' closed' }, [
          h('div', { class: 'kp-bars' }, [h('span', { class: 'kp-new', 'data-h': String(Math.round(100 * x.n / max)) }), h('span', { class: 'kp-done', 'data-h': String(Math.round(100 * x.c / max)) })])]);
      }));
    chart.querySelectorAll('[data-h]').forEach(function (b) { b.style.height = Math.max(2, +b.dataset.h) + '%'; });
    var days = closed.map(function (i) { return (Date.parse(i.updated_at || i.created_at) - Date.parse(i.created_at)) / DAY; }).filter(function (d) { return d >= 0; }).sort(function (a, b) { return a - b; });
    var median = days.length ? days[Math.floor(days.length / 2)] : null;
    var oldest = open.slice().sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); })[0];
    var unowned = open.filter(function (i) { return !i.assignee; });
    var stat = function (v, k, onclick) { return h(onclick ? 'button' : 'div', { class: 'kp-stat', type: onclick ? 'button' : null, onclick: onclick || null }, [h('b', { text: v }), h('span', { text: k })]); };
    var nNew = weeks[7].n, nDone = weeks[7].c;
    var verdict = nDone >= nNew ? 'Keeping up: as much closed as came in this week.' : (nNew - nDone) + ' more came in than were closed this week.';
    var keep = h('section', { class: 'card kp', 'aria-label': 'Are we keeping up?' }, [
      h('h2', { text: 'Are we keeping up?' }), h('p', { class: 'kp-verdict', text: verdict }),
      chart, h('div', { class: 'kp-key' }, [h('span', {}, [h('i', { class: 'kp-new' }), 'New']), h('span', {}, [h('i', { class: 'kp-done' }), 'Closed']), h('span', { class: 'kp-span', text: 'Last 8 weeks' })]),
      h('div', { class: 'kp-stats' }, [
        stat(median == null ? '\u2014' : median < 1 ? 'Same day' : Math.round(median) + ' days', 'Typical time to close'),
        stat(oldest ? (function (t) { return t.charAt(0).toUpperCase() + t.slice(1); })(age(oldest.created_at)) : '\u2014', 'Oldest open item', oldest ? function (e) { ovOpen(oldest.id, e.currentTarget); } : null),
        stat(String(unowned.length), 'Open with no owner', unowned.length ? function () { idsModal('Open with no owner', unowned.map(function (i) { return i.id; })); } : null)])]);
    // 2. What the team agrees on: the most agreed open items.
    var agreed = open.filter(function (i) { return i.score > 0; }).sort(function (a, b) { return b.score - a.score || b.comment_count - a.comment_count; });
    var agree = h('section', { class: 'card kp', 'aria-label': 'What the team agrees on' }, [
      h('h2', { text: 'What the team agrees on' }), h('p', { class: 'kp-verdict', text: 'Open items with the most agreement' }),
      agreed.length ? h('ol', { class: 'kp-agree' }, agreed.slice(0, 5).map(function (i) {
        var last = OV.lastId === i.id;
        return h('li', {}, [h('button', { type: 'button', class: 'pc-row kp-row' + (last ? ' km-last' : ''), 'data-id': i.id, 'aria-description': last ? 'Last opened' : null, onclick: function (e) { ovOpen(i.id, e.currentTarget); } }, [
          h('span', { class: 'kp-score', text: '+' + i.score }),
          h('span', { class: 'kp-txt' }, [h('span', { class: 'pc-t', text: clipWords(i.title || i.message, 100) }), h('span', { class: 'pc-m', text: placeOf(i) + ' \u00b7 ' + (STATUS[i.status] || i.status) })])])]);
      })) : h('p', { class: 'pc-empty', text: 'Nobody has agreed with an open item yet. Agree on items in their panel to rank them here.' }),
      agreed.length > 5 ? h('button', { type: 'button', class: 'btn ghost sm pc-all', text: 'See all ' + agreed.length, onclick: function () { idsModal('What the team agrees on', agreed.map(function (i) { return i.id; })); } }) : null]);
    // 3. Latest activity, folded.
    var feed = h('div', { class: 'feed' });
    (st.recent || []).forEach(function (a) { feed.appendChild(event(a)); });
    var act = h('details', { class: 'card kp-act' }, [h('summary', {}, [h('b', { text: 'Latest activity' }), h('span', { class: 'meta', text: (st.recent || []).length ? ' \u00b7 ' + (st.recent[0] ? name(st.recent[0].actor) + ' ' + ago(st.recent[0].created_at) : '') : '' })]), feed]);
    return h('div', { class: 'kp-wrap' }, [h('div', { class: 'kp-grid' }, [keep, agree]), act]);
  }
  // Each stat opens what it counts in a dialog (owner, 24 Dec 2026: "the stat blocks at the top of the page should open
  // what they are referencing in a modal"). Choosing an item opens it as everywhere else.
  function kpi(v, k, accent, kind) {
    return h('button', { class: 'card kpi' + (accent ? ' accent' : ''), type: 'button', 'aria-haspopup': 'dialog', 'aria-label': k + ': ' + (v || 0) + '. Show them', onclick: function () { kpiModal(kind, k); } },
      [h('span', { class: 'v', text: String(v || 0) }), h('span', { class: 'k', text: k })]);
  }
  // The full list for the Overview and the dialogs (26 Dec 2026: no longer every item every 30 seconds). The first load and
  // one every 10 minutes are full (that also drops deleted items); in between only what changed since the last load is
  // asked for and merged in.
  var ALL = { at: null, full: 0, p: null };
  // One request at a time: parts of the page that ask while a load is on its way share it.
  function loadAllItems(force) {
    if (ALL.p && !force) return ALL.p;
    ALL.p = loadAllNow(force);
    var clear = function () { ALL.p = null; };
    ALL.p.then(clear, clear);
    return ALL.p;
  }
  function loadAllNow(force) {
    var now = Date.now();
    if (!force && S.all && ALL.at && now - ALL.full < 10 * 60e3) {
      var since = new Date(Date.parse(ALL.at) - 5000).toISOString(); // a little overlap for clock differences
      return api('feedback?scope=all&sort=updated&limit=1000&since=' + encodeURIComponent(since)).then(function (d) {
        if (d.items.length) {
          var byId = {}; d.items.forEach(function (i) { byId[i.id] = i; });
          var known = {}; var merged = S.all.map(function (i) { known[i.id] = 1; return byId[i.id] || i; });
          d.items.forEach(function (i) { if (!known[i.id]) merged.unshift(i); });
          merged.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
          S.all = merged;
        }
        ALL.at = new Date(now).toISOString();
        return S.all;
      });
    }
    return api('feedback?scope=all&sort=new&limit=1000').then(function (d) { S.all = d.items; ALL.at = new Date(now).toISOString(); ALL.full = now; return S.all; });
  }
  var KPI_PICK = {
    total: { intro: 'All feedback.', pick: function (l) { return l; } },
    open: { intro: 'Feedback not yet closed.', pick: function (l) { return l.filter(function (i) { return CLOSED.indexOf(i.status) < 0; }); } },
    week: { intro: 'Feedback sent in the last 7 days.', pick: function (l) { return l.filter(function (i) { return Date.now() - new Date(i.created_at).getTime() < 7 * 864e5; }); } },
    urgent: { intro: 'Open feedback marked high or critical.', pick: function (l) { return l.filter(function (i) { return (i.priority === 'critical' || i.priority === 'high') && CLOSED.indexOf(i.status) < 0; }).sort(function (a, b) { return (a.priority === 'critical' ? 0 : 1) - (b.priority === 'critical' ? 0 : 1); }); } },
    comments: { intro: 'Feedback with replies.', pick: function (l) { return l.filter(function (i) { return i.comment_count > 0; }).sort(function (a, b) { return b.comment_count - a.comment_count; }); } },
  };
  function kpiModal(kind, label) {
    var back = document.activeElement;
    var body = h('div', { class: 'km-body' });
    var dlg = h('dialog', { class: 'km', 'aria-labelledby': 'km-h' }, [
      h('div', { class: 'km-head' }, [h('h2', { id: 'km-h', text: label }), h('button', { class: 'btn ghost km-x', type: 'button', 'aria-label': 'Close', html: ICONS.x, onclick: function () { dlg.close(); } })]),
      body,
    ]);
    dlg.addEventListener('close', function () { if (dlg.__parked) return; dlg.remove(); if (back && back.focus && document.body.contains(back)) back.focus({ preventScroll: true }); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    body.appendChild(h('p', { class: 'meta', text: 'Loading…' }));
    var ready = S.all ? Promise.resolve(S.all) : loadAllItems();
    ready.then(function (all) {
      body.innerHTML = '';
      if (kind === 'people') return peopleList(body, all, dlg);
      dlg.__sort = kind === 'comments' ? 'talk' : kind === 'week' ? 'new' : 'urgent';
      dlg.__rebuild = function (a) { itemsList(body, KPI_PICK[kind].pick(a), KPI_PICK[kind].intro, dlg); };
      dlg.__rebuild(all);
    }).catch(function (e) { body.innerHTML = ''; body.appendChild(h('p', { class: 'meta', text: e.message || 'Couldn\'t load the feedback.' })); });
  }
  // The items in a dialog, with a search box and filters (owner, 24 Dec 2026: "the total feedback modal needs a search
  // bar and filters that make sense to easily get to the items that matter"). Filters list only what is in the list,
  // with counts; everything is matched here, in the browser, on the items already loaded.
  var KM_PRIO = { critical: 0, high: 1, normal: 2, low: 3 };
  function kmText(i) {
    return ['#' + i.id, i.title, i.message, name(i.author_email), i.author_email, i.path, i.asset_label, i.asset, projectName(projectOf(i)),
      TYPES[i.type], STATUS[i.status], (i.tags || []).join(' '), i.assignee ? name(i.assignee) : ''].join(' ').toLowerCase();
  }
  // Owner, 25 Dec 2026: "It's hard to differentiate one issue from another and hard to track what's important and what's
  // not." So: the list is split into Needs attention (open + critical/high, or open with no change for 2 weeks), Open and
  // Closed (folded); each row leads with what was said, a priority edge and word for urgent items, status on the right,
  // and one quiet line of where / who / when. Quick views on top; the finer filters sit behind "More filters".
  var KM_STALE = 14 * 864e5;
  function kmOpen(i) { return CLOSED.indexOf(i.status) < 0; }
  /** Critical counts only once an admin set or confirmed it (owner, 25 Dec 2026); a sender's critical is "check". */
  function kmCritical(i) { return i.priority === 'critical' && !!i.priority_confirmed_at; }
  function kmRank(i) { return kmCritical(i) ? 0 : i.priority === 'critical' ? 1 : i.priority === 'high' ? 2 : i.priority === 'normal' ? 3 : 4; }
  function kmStale(i) { return kmOpen(i) && Date.now() - new Date(i.updated_at || i.created_at).getTime() > KM_STALE; }
  function kmUrgent(i) { return kmOpen(i) && (i.priority === 'critical' || i.priority === 'high'); }
  function kmAttention(i) { return kmUrgent(i) || kmStale(i); }
  function kmAge(i) { var d = Math.floor((Date.now() - new Date(i.updated_at || i.created_at).getTime()) / 864e5); return d >= 14 ? Math.floor(d / 7) + ' weeks' : d + ' days'; }
  function kmRow(i, dlg) {
    var last = dlg.__lastId === i.id; // the item you last opened from here (owner, 25 Dec 2026)
    var where = i.asset ? (i.asset_label || i.asset) : (i.path || '/');
    return h('li', {}, [h('button', { class: 'km-it km-p-' + (i.priority === 'critical' && !kmCritical(i) ? 'check' : i.priority) + (kmOpen(i) ? '' : ' km-closed') + (last ? ' km-last' : ''), type: 'button', 'data-km-id': i.id,
      'aria-description': last ? 'Last opened' : null, onclick: function () { parkDialog(dlg, i.id); openItem(i.id); } }, [
      h('span', { class: 'km-main' }, [
        h('span', { class: 'km-title' }, [kmCritical(i) ? h('span', { class: 'km-prio km-prio-critical', title: 'Critical, confirmed by ' + name(i.priority_confirmed_by), text: 'Critical' })
          : i.priority === 'critical' ? h('span', { class: 'km-prio km-prio-check', title: (i.priority_source === 'ai' ? 'The AI rated this critical' : 'The sender marked this critical') + '; an admin hasn\u2019t confirmed it', text: (i.priority_source === 'ai' ? 'Critical? AI' : 'Marked critical') + ' \u00b7 check' })
          : i.priority === 'high' ? h('span', { class: 'km-prio km-prio-high', text: 'High' }) : null,
          h('span', { text: clipWords(i.title || i.message, 180) })]),
        h('span', { class: 'km-sub' }, [h('b', { text: '#' + i.id }), ' · ' + (TYPES[i.type] || i.type) + ' · ' + projectName(projectOf(i)) + ' · ' + where + ' · ' + name(i.author_email) + ' · ' + ago(i.created_at),
          kmStale(i) ? h('span', { class: 'km-stale', text: ' · No change for ' + kmAge(i) }) : null]),
      ]),
      h('span', { class: 'km-side' }, [
        last ? h('span', { class: 'km-lasttag', text: 'Last opened' }) : null,
        statusPill(i.status),
        h('span', { class: 'km-sig' }, [
          i.score ? h('span', { class: 'km-votes', title: 'Agree score', text: (i.score > 0 ? '+' : '') + i.score }) : null,
          i.comment_count ? h('span', { class: 'km-com', title: i.comment_count + ' comment' + (i.comment_count === 1 ? '' : 's'), html: ICONS.chat + i.comment_count }) : null,
          i.assignee ? h('span', { class: 'km-who', title: 'Owner: ' + name(i.assignee) }, [avatar(i.assignee, 'sm')]) : null]),
      ]),
    ])]);
  }
  function itemsList(body, list, intro, dlg) {
    var more = S.stats && S.stats.total > (S.all || []).length;
    body.appendChild(h('p', { class: 'meta km-intro', text: intro + (more ? ' From the latest ' + S.all.length + '.' : '') }));
    if (!list.length) { body.appendChild(h('p', { class: 'km-empty', text: 'Nothing here.' })); return; }
    // The filters live on the dialog, so they survive opening an item and coming back (owner, 25 Dec 2026).
    var F = dlg.__F || (dlg.__F = { q: '', view: 'all', status: '', project: '', type: '', priority: '', sort: dlg.__sort || 'urgent', more: false, closedOpen: false });
    var count = function (key) { var m = {}; list.forEach(function (i) { var k = key(i); if (k) m[k] = (m[k] || 0) + 1; }); return m; };
    var sel = function (label, key, opts) {
      var e = h('select', { class: 'input km-sel', 'aria-label': label, onchange: function () { F[key] = e.value; draw(); } }, opts.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
      e.value = F[key]; return e;
    };
    var withCounts = function (all, m, labels) { return [['', all]].concat(Object.keys(m).sort(function (a, b) { return m[b] - m[a]; }).map(function (k) { return [k, (labels ? labels(k) : k) + ' (' + m[k] + ')']; })); };
    var VIEWS = [['all', 'All', function () { return true; }], ['attention', 'Needs attention', kmAttention], ['open', 'Open', kmOpen], ['closed', 'Closed', function (i) { return !kmOpen(i); }]];
    var views = h('div', { class: 'km-views', role: 'group', 'aria-label': 'Show' }, VIEWS.map(function (v) {
      var n = list.filter(v[2]).length;
      return h('button', { type: 'button', class: 'km-view' + (v[0] === 'attention' && n ? ' is-alert' : ''), 'aria-pressed': String(F.view === v[0]), disabled: !n && v[0] !== 'all',
        onclick: function () { F.view = v[0]; views.querySelectorAll('.km-view').forEach(function (b, k) { b.setAttribute('aria-pressed', String(VIEWS[k][0] === F.view)); }); draw(); } },
        [v[1] + ' ', h('span', { class: 'n', text: String(n) })]);
    }));
    var st = count(function (i) { return i.status; });
    var statusSel = sel('Status', 'status', [['', 'Any status']].concat(Object.keys(st).sort(function (a, b) { return st[b] - st[a]; }).map(function (k) { return [k, (STATUS[k] || k) + ' (' + st[k] + ')']; })));
    var projSel = sel('Project', 'project', withCounts('All projects', count(function (i) { return projectOf(i); }), projectName));
    var typeSel = sel('Type', 'type', withCounts('All types', count(function (i) { return i.type; }), function (k) { return TYPES[k] || k; }));
    var prioSel = sel('Priority', 'priority', withCounts('Any priority', count(function (i) { return i.priority; }), function (k) { return PRIORITY[k] || k; }));
    var sortSel = sel('Sort', 'sort', [['urgent', 'Most urgent'], ['new', 'Newest'], ['votes', 'Most agreed'], ['talk', 'Most discussed'], ['old', 'Oldest']]);
    var q = h('input', { class: 'input km-q', type: 'search', placeholder: 'Search words, #number, person, page or asset', 'aria-label': 'Search this feedback', autocomplete: 'off', value: F.q,
      oninput: function () { F.q = q.value; draw(); } });
    var nMore = function () { return [F.status, F.project, F.type, F.priority].filter(Boolean).length; };
    var moreBtn = h('button', { type: 'button', class: 'btn ghost km-morebtn', 'aria-expanded': String(F.more), onclick: function () { F.more = !F.more; moreBtn.setAttribute('aria-expanded', String(F.more)); filters.hidden = !F.more; } });
    var filters = h('div', { class: 'km-filters', hidden: !F.more }, [statusSel, projSel, typeSel, prioSel]);
    var clear = h('button', { class: 'btn ghost km-clear', type: 'button', text: 'Clear', onclick: function () {
      F.q = ''; F.view = 'all'; F.status = F.project = F.type = F.priority = ''; q.value = ''; statusSel.value = projSel.value = typeSel.value = prioSel.value = '';
      views.querySelectorAll('.km-view').forEach(function (b, k) { b.setAttribute('aria-pressed', String(k === 0)); }); draw(); q.focus();
    } });
    var n = h('p', { class: 'km-count', role: 'status', 'aria-live': 'polite' });
    var out = h('div', { class: 'km-out' });
    var tools = list.length > 5;
    if (tools) body.appendChild(h('div', { class: 'km-tools' }, [
      h('div', { class: 'km-search' }, [q, h('label', { class: 'km-sortl' }, [h('span', { text: 'Sort' }), sortSel])]),
      h('div', { class: 'km-row2' }, [views, moreBtn, clear]), filters]));
    body.appendChild(n); body.appendChild(out);
    var byS = {
      new: function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); },
      old: function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); },
      urgent: function (a, b) { return (kmRank(a) - kmRank(b)) || (kmStale(b) - kmStale(a)) || b.score - a.score || String(b.created_at).localeCompare(String(a.created_at)); },
      votes: function (a, b) { return b.score - a.score || b.comment_count - a.comment_count; },
      talk: function (a, b) { return b.comment_count - a.comment_count || b.score - a.score; },
    };
    function section(title, hint, items, cls, fold) {
      if (!items.length) return null;
      var ul = h('ul', { class: 'km-list' }, items.slice(0, 200).map(function (i) { return kmRow(i, dlg); }));
      var head = [h('span', { class: 'km-sh-t', text: title }), h('span', { class: 'km-sh-n', text: String(items.length) }), hint ? h('span', { class: 'km-sh-hint', text: hint }) : null];
      if (fold) {
        var d = h('details', { class: 'km-sec ' + cls, open: F.closedOpen || items.some(function (i) { return i.id === dlg.__lastId; }) }, [h('summary', { class: 'km-sh' }, head), ul]);
        d.addEventListener('toggle', function () { F.closedOpen = d.open; });
        return d;
      }
      return h('section', { class: 'km-sec ' + cls }, [h('h3', { class: 'km-sh' }, head), ul]);
    }
    function draw() {
      var words = F.q.toLowerCase().split(/\s+/).filter(Boolean);
      var view = VIEWS.filter(function (v) { return v[0] === F.view; })[0] || VIEWS[0];
      var res = list.filter(function (i) {
        if (!view[2](i)) return false;
        if (F.status && i.status !== F.status) return false;
        if (F.project && projectOf(i) !== F.project) return false;
        if (F.type && i.type !== F.type) return false;
        if (F.priority && i.priority !== F.priority) return false;
        if (words.length) { var t = kmText(i); for (var w = 0; w < words.length; w++) if (t.indexOf(words[w]) < 0) return false; }
        return true;
      }).sort(byS[F.sort]);
      var filtered = words.length || F.view !== 'all' || nMore();
      clear.hidden = !filtered;
      moreBtn.textContent = 'More filters' + (nMore() ? ' (' + nMore() + ')' : '');
      n.textContent = filtered ? res.length + ' of ' + list.length + ' item' + (list.length === 1 ? '' : 's') : list.length + ' item' + (list.length === 1 ? '' : 's');
      out.innerHTML = '';
      if (!res.length) { out.appendChild(h('p', { class: 'km-empty', text: 'Nothing matches. Try fewer words or clear the filters.' })); return; }
      var att = res.filter(kmAttention), open = res.filter(function (i) { return kmOpen(i) && !kmAttention(i); }), closed = res.filter(function (i) { return !kmOpen(i); });
      [section('Needs attention', 'Critical or high priority, or no change for 2 weeks', att, 'is-att'),
        section('Open', null, open, 'is-open'),
        section('Closed', null, closed, 'is-closed', F.view !== 'closed')].forEach(function (x) { if (x) out.appendChild(x); });
      if (res.length > 200) out.appendChild(h('p', { class: 'km-empty', text: 'Showing up to 200 per group. Search or filter to narrow it down.' }));
    }
    draw();
    if (tools && !dlg.__returning) setTimeout(function () { q.focus(); }, 0);
  }
  // An item opened from a dialog: the dialog steps aside and comes back, as it was, when the item closes (owner, 25 Dec
  // 2026: "when I'm done with … that piece of feedback in the side panel and close it, I should be back to the same spot
  // where I was on the other modal"). The list is reloaded so what changed shows; scroll and filters are kept.
  var parkedDlg = null;
  function parkDialog(dlg, id) {
    dlg.__parked = true; dlg.__scroll = dlg.scrollTop; dlg.__itemId = id; dlg.__lastId = id;
    dlg.close(); parkedDlg = dlg;
  }
  function dropParked() { if (parkedDlg) { parkedDlg.__parked = false; parkedDlg.remove(); parkedDlg = null; } }
  function unparkDialog() {
    var dlg = parkedDlg; parkedDlg = null;
    if (!dlg) return false;
    dlg.__parked = false;
    dlg.showModal();
    var restore = function () {
      dlg.scrollTop = dlg.__scroll || 0;
      dlg.querySelectorAll('.km-last').forEach(function (e) { e.classList.remove('km-last'); });
      var row = dlg.querySelector('[data-km-id="' + dlg.__itemId + '"]');
      if (row) { row.classList.add('km-last'); row.scrollIntoView({ block: 'nearest' }); }
      var b = row || dlg.querySelector('.km-q') || dlg.querySelector('.km-x');
      if (b) b.focus({ preventScroll: true });
    };
    restore();
    if (dlg.__rebuild) loadAllItems().then(function (all) {
      var body = dlg.querySelector('.km-body'); var y = dlg.scrollTop;
      if (!body || !dlg.open) return;
      body.innerHTML = ''; dlg.__returning = true; dlg.__rebuild(all); dlg.__returning = false;
      dlg.__scroll = y; restore();
    }).catch(function () {});
    return true;
  }
  function peopleList(body, all, dlg) {
    var ppl = (S.stats && S.stats.people) || [];
    body.appendChild(h('p', { class: 'meta km-intro', text: ppl.length + ' people have sent feedback. Choose one to see theirs.' }));
    var ul = h('ul', { class: 'km-list' });
    ppl.forEach(function (p) {
      ul.appendChild(h('li', {}, [h('button', { class: 'km-it km-person', type: 'button', onclick: function () {
        body.innerHTML = '';
        body.appendChild(h('button', { class: 'btn ghost km-back', type: 'button', text: '← All contributors', onclick: function () { body.innerHTML = ''; peopleList(body, all, dlg); } }));
        dlg.__F = null;
        dlg.__rebuild = function (a) {
          body.innerHTML = '';
          body.appendChild(h('button', { class: 'btn ghost km-back', type: 'button', text: '← All contributors', onclick: function () { body.innerHTML = ''; dlg.__F = null; peopleList(body, a, dlg); } }));
          itemsList(body, a.filter(function (i) { return i.author_email === p.k; }), name(p.k) + '\u2019s feedback.', dlg);
        };
        dlg.__rebuild(all);
        var b = body.querySelector('.km-back'); if (b) b.focus();
      } }, [avatar(p.k), h('span', { class: 'km-main' }, [h('b', { text: name(p.k) })]), h('span', { class: 'km-n', text: String(p.n) })])]));
    });
    body.appendChild(ul);
  }
  function rows(obj, labels) {
    var total = Object.keys(obj).reduce(function (a, k) { return a + obj[k]; }, 0) || 1;
    var r = h('div', { class: 'rows' });
    Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }).forEach(function (k) {
      r.appendChild(h('div', { class: 'rowbar' }, [h('span', { class: 't', text: labels[k] || k }), h('span', { class: 'n', text: obj[k] }),
        h('span', { class: 'track' }, [h('b', { style: 'width:' + (100 * obj[k] / total) + '%' })])]));
    });
    return r;
  }
  function pageRows(list) {
    var max = Math.max.apply(null, list.map(function (p) { return p.n; }).concat([1]));
    var r = h('div', { class: 'rows' });
    list.forEach(function (p) {
      var parts = p.k.split(' ');
      r.appendChild(h('div', { class: 'rowbar' }, [
        h('span', { class: 't clickable', title: p.k, role: 'button', tabindex: '0', onkeydown: activate, onclick: function () { S.filters = Object.assign({}, S.filters, { q: parts.slice(1).join(' '), status: '' }); loadItems().then(function () { go('inbox'); }); } },
          [h('span', { class: 'pill site', text: projectName(parts[0]) }), ' ' + (parts.slice(1).join(' ') || '/')]),
        h('span', { class: 'n', text: p.n }), h('span', { class: 'track' }, [h('b', { style: 'width:' + (100 * p.n / max) + '%' })])]));
    });
    return r;
  }
  function assetRows(list) {
    var max = Math.max.apply(null, list.map(function (a) { return a.n; }).concat([1]));
    var r = h('div', { class: 'rows' });
    list.forEach(function (a) {
      r.appendChild(h('div', { class: 'rowbar' }, [
        h('span', { class: 't clickable', title: a.project + ' · ' + a.asset, role: 'button', tabindex: '0', onkeydown: activate, onclick: function () { S.filters = Object.assign({}, S.filters, { project: a.project, asset: a.asset, q: '', status: '' }); loadItems().then(function () { go('inbox'); }); } },
          [h('span', { class: 'pill site', text: projectName(a.project) }), ' ' + clipWords(a.label || a.asset, 60)]),
        h('span', { class: 'n', text: a.n }), h('span', { class: 'track' }, [h('b', { style: 'width:' + (100 * a.n / max) + '%' })])]));
    });
    return r;
  }
  function event(a) {
    var verb = { created: 'added feedback', updated: 'updated', commented: 'replied on', noted: 'added a note to', deleted: 'deleted',
      admin_added: 'added an admin', admin_removed: 'removed an admin', setting_changed: 'changed a setting',
      decided: { implement: 'chose Implement for', send_to_team: 'sent to the team:', deny: 'denied', later: 'parked', reject: 'rejected', reopen: 'reopened' }[(a.detail || {}).decision],
      validity: 'checked whether this is still an issue:', ops_progress: 'updated the build of',
      // Asset review (README "Asset review"): reactions, @mentions, the asset's review state.
      reacted: { '1': 'agreed with', '-1': 'disagreed with', '0': 'took back a reaction on' }[String((a.detail || {}).value)], mentioned: 'mentioned someone on', asked: 'asked a question on',
      review_state: 'set the review state of', review_published: 'published the review of', review_reopened: 'reopened the review of',
      state: 'changed the state of', assigned: 'assigned',
      ops_autofix: { verified: 'marked fixed (auto-fix verified):', reverted: 'reopened (auto-fix reverted):', rejected: 'reopened (auto-fix rejected):' }[(a.detail || {}).event] }[a.action] || a.action;
    var what = a.feedback_id ? '#' + a.feedback_id : /^review_/.test(a.action) && a.detail ? (a.detail.project + ' asset ' + a.detail.asset) : (a.detail && (a.detail.email || a.detail.key)) || '';
    var extra = a.action === 'validity' && a.detail ? (a.detail.closed ? 'it had been fixed, so it was closed' : '')
      : a.action === 'ops_progress' && a.detail ? stepLabel(a.detail.state)
      : a.action === 'decided' && a.detail && a.detail.state ? stepLabel(a.detail.state)
      : (a.action === 'ops_autofix' || a.action === 'decided') && a.detail && a.detail.status ? 'status → ' + (STATUS[a.detail.status.to] || a.detail.status.to) + (a.detail.remind_on ? ' · remind on ' + a.detail.remind_on : '') + (a.detail.category ? ' · ' + (REJECT[a.detail.category] || a.detail.category) : '')
      : a.action === 'setting_changed' && a.detail ? (a.detail.from || '—') + ' → ' + a.detail.to
      : a.action === 'review_state' && a.detail ? ({ in_review: 'In review', changes_requested: 'Changes requested', approved: 'Approved' }[a.detail.to] || a.detail.to)
      : a.action === 'review_published' && a.detail ? 'version ' + (a.detail.version || '?') + (a.detail.forced ? ' · published anyway with ' + a.detail.open + ' open' : '')
      : a.action === 'state' && a.detail ? (STATUS[a.detail.to] || a.detail.to) + (a.detail.reason ? ' · ' + a.detail.reason : '')
      : a.action === 'updated' ? Object.keys(a.detail || {}).map(function (k) { var c = a.detail[k]; return k + ' → ' + (k === 'status' ? (STATUS[c.to] || c.to) : Array.isArray(c.to) ? c.to.join(', ') : (c.to || '—')); }).join(', ') : '';
    return h('div', { class: 'ev' }, [avatar(a.actor), h('div', {}, [
      h('b', { text: name(a.actor) }), ' ' + verb + ' ',
      a.feedback_id && a.action !== 'deleted' ? h('span', { class: 'clickable', role: 'button', tabindex: '0', onkeydown: activate, style: 'font-weight:700;color:var(--g)', text: what, onclick: function () { openItem(a.feedback_id); } }) : what,
      extra ? h('div', { class: 'when', text: extra }) : null,
      h('div', { class: 'when', text: ago(a.created_at) }),
    ])]);
  }

  // ------------------------------------------------------------- inbox
  function filterBar() {
    var f = S.filters;
    function sel(key, label, opts) {
      var s = h('select', { class: 'input', 'aria-label': label, onchange: function () { f[key] = s.value; if (key === 'project') f.topic = ''; loadItems().then(function () { renderMain(true); }); } });
      s.appendChild(h('option', { value: '', text: label }));
      Object.keys(opts).forEach(function (k) { s.appendChild(h('option', { value: k, text: opts[k], selected: f[key] === k })); });
      return s;
    }
    var statusSel = sel('status', 'Any status', Object.assign({ 'new,reviewing,agreed,planned': 'Open (all)' }, STATUS));
    statusSel.value = f.status;
    var owner = personInput({ 'aria-label': 'Filter by owner', placeholder: 'Owner: anyone', title: 'Type a name to show one person’s items; clear to show everyone’s' }, f.assignee, function (v) {
      f.assignee = v || ''; loadItems().then(function () { renderMain(true); });
    });
    var search = h('input', { class: 'input search', type: 'search', placeholder: 'Search feedback, pages, assets, people…', value: f.q });
    var known = Object.keys((S.stats && (S.stats.byProject || S.stats.bySite)) || {});
    if (f.project && known.indexOf(f.project) < 0) known.push(f.project);
    var assets = { __none__: 'Pages only (no asset)' };
    ((S.stats && S.stats.topAssets) || []).forEach(function (a) { if (!f.project || a.project === f.project) assets[a.asset] = (f.project ? '' : projectName(a.project) + ' · ') + clipWords(a.label || a.asset, 50); });
    if (f.asset && !assets[f.asset]) assets[f.asset] = f.asset;
    var t; search.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { f.q = search.value.trim(); loadItems().then(function () { renderMain(true); var s2 = mainEl.querySelector('.search'); if (s2) { s2.focus(); s2.setSelectionRange(s2.value.length, s2.value.length); } }); }, 250); });
    return h('div', { class: 'toolbar' }, [search, statusSel, sel('type', 'Any type', TYPES), sel('project', 'All projects', projectLabels(known)),
      TOPICS[f.project] ? sel('topic', 'Any part', TOPICS[f.project]) : null, sel('asset', 'Any asset', assets), sel('priority', 'Any priority', PRIORITY),
      owner,
      sel('sort', 'Sort', { new: 'Newest', updated: 'Recently active', votes: 'Most agreed', discussed: 'Most discussed', priority: 'Priority', old: 'Oldest' })]);
  }
  function inbox() {
    mainEl.appendChild(head('Inbox', S.items.length + ' item' + (S.items.length === 1 ? '' : 's'), [h('a', { class: 'btn', href: API + 'export.csv', html: ICONS.download + ' Export CSV' })]));
    mainEl.appendChild(quickFilters());
    mainEl.appendChild(filterBar());
    if (!S.items.length) { mainEl.appendChild(h('div', { class: 'card empty' }, [h('h3', { text: 'Nothing matches' }), h('p', { text: 'Try clearing a filter.' })])); return; }
    var list = h('div', { class: 'items' });
    S.items.forEach(function (i) {
      // The row is a card holding the item button and, under it, where the person was (with a link to that spot):
      // a link can't sit inside a button.
      list.appendChild(h('div', { class: 'itw' + (S.openId === i.id ? ' sel' : '') }, [h('button', { class: 'it', type: 'button', 'data-id': i.id, onclick: function () { openItem(i.id); } }, [
        h('span', { class: 'id', text: '#' + i.id }),
        h('span', {}, [
          h('span', { class: 'meta' }, [prioDot(i.priority), typePill(i), statusPill(i.status), h('span', { class: 'pill site', text: projectName(projectOf(i)) }),
            assetPill(i), topicPill(i), h('span', { text: i.path }), h('span', { class: 'by', text: name(i.author_email) + ' · ' + ago(i.created_at) })]),
          h('p', { class: 'msg', text: i.message }),
        ]),
        h('span', { class: 'right' }, [
          i.assignee ? avatar(i.assignee) : null,
          i.attachment_count ? h('span', { title: i.attachment_count + ' screenshot' + (i.attachment_count === 1 ? '' : 's'), html: ICONS.img + i.attachment_count }) : null,
          h('span', { title: i.comment_count + ' comment' + (i.comment_count === 1 ? '' : 's'), html: ICONS.chat + i.comment_count }),
          h('b', { title: 'Agree score', text: (i.score > 0 ? '+' : '') + i.score }),
        ]),
      ]), whereLine(i), rowActions(i)]));
    });
    mainEl.appendChild(list);
  }
  // Owner's quick filters, as buttons (aria-pressed), above the detailed filters.
  function quickFilters() {
    return h('div', { class: 'quick', role: 'group', 'aria-label': 'Show' }, QUICK.map(function (q) {
      return h('button', { type: 'button', class: 'chip', 'aria-pressed': S.filters.status === q[0] ? 'true' : 'false', onclick: function () {
        S.filters.status = q[0]; loadItems().then(function () { renderMain(true); });
      } }, [q[1], q[0] && S.stats && q[0].indexOf(',') < 0 ? h('span', { class: 'n', text: String(S.stats.byStatus[q[0]] || 0) }) : null]);
    }));
  }
  // The four owner decisions on every item still waiting for one, as buttons (never in a menu).
  function isOwner() { return S.me && S.me.role === 'owner'; }
  function undecided(i) { return ['new', 'reviewing', 'agreed', 'planned'].indexOf(i.status) >= 0; }
  function rowActions(i) {
    if (!isOwner() || !undecided(i)) return i.validity && i.validity.result !== 'still_valid' ? validityPill(i.validity) : null;
    function open(panel) { return function () { openItem(i.id, { panel: panel }); }; }
    return h('div', { class: 'decide row-decide', role: 'group', 'aria-label': 'Decide #' + i.id }, [
      h('button', { type: 'button', class: 'btn primary sm', text: 'Implement', onclick: function () { openItem(i.id, { panel: 'implement', implement: true }); } }),
      h('button', { type: 'button', class: 'btn sm', text: 'Later', onclick: open('later') }),
      h('button', { type: 'button', class: 'btn sm', text: 'Deny', onclick: open('deny') }),
      h('button', { type: 'button', class: 'btn sm', text: 'Reject', onclick: open('reject') }),
      i.validity && i.validity.result !== 'still_valid' ? validityPill(i.validity) : null,
    ]);
  }
  function validityPill(v) { return h('span', { class: 'pill v-checked', title: v.summary || '', text: 'Checked ' + checkedOn(v.checked_at) }); }

  // ------------------------------------------------------------- board
  function board() {
    mainEl.appendChild(head('Board', 'Drag cards between columns to move them through the process.'));
    var saved = S.filters.status;
    var b = h('div', { class: 'board' });
    Object.keys(STATUS).forEach(function (s) {
      var items = S.items.filter(function (i) { return i.status === s; });
      var col = h('div', { class: 'col', 'data-status': s }, [h('h3', {}, [STATUS[s], h('span', { text: items.length })])]);
      col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', function () { col.classList.remove('over'); });
      col.addEventListener('drop', function (e) {
        e.preventDefault(); col.classList.remove('over');
        var id = parseInt(e.dataTransfer.getData('text/plain'), 10);
        var item = S.items.filter(function (i) { return i.id === id; })[0];
        if (!item || item.status === s) return;
        if (s === 'implementing') { toast('Use Implement on the item to have it built.'); return; }
        if (OWNER_STATUSES.indexOf(s) >= 0 && !isOwner()) { toast('Only an owner can move items to ' + STATUS[s] + '.'); return; }
        item.status = s; renderMain(true);
        api('feedback/' + id, { method: 'PATCH', body: { status: s } }).then(function () { toast('#' + id + ' moved to ' + STATUS[s]); sync(); }).catch(function (er) { toast(er.message); sync(); });
      });
      items.forEach(function (i) {
        var t = h('div', { class: 'tile', 'data-id': i.id, draggable: 'true', role: 'button', tabindex: '0', 'aria-label': '#' + i.id + ' ' + typeLabel(i) + ': ' + clipWords(i.message, 80), onkeydown: activate, onclick: function () { openItem(i.id); } }, [
          h('div', { class: 'meta' }, [prioDot(i.priority), h('b', { style: 'color:var(--g)', text: '#' + i.id }), typePill(i), h('span', { class: 'pill site', text: projectName(projectOf(i)) }), assetPill(i), topicPill(i)]),
          h('p', { class: 'msg', text: i.message }),
          h('div', { class: 'meta' }, [h('span', { text: i.path }), h('span', { class: 'cnt', style: 'margin-left:auto', html: ICONS.chat + i.comment_count + ' · ' + (i.score > 0 ? '+' : '') + i.score }), i.assignee ? avatar(i.assignee) : null]),
        ]);
        t.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', String(i.id)); });
        col.appendChild(t);
      });
      b.appendChild(col);
    });
    if (saved !== '') { S.filters.status = ''; loadItems().then(function () { renderMain(true); }); }
    mainEl.appendChild(b);
  }

  // ------------------------------------------------------------- themes
  function generate() {
    S.generating = true; renderMain(true);
    api('summary', { method: 'POST' }).then(function (d) { S.summary = d.summary; toast('Summary updated'); })
      .catch(function (e) { toast(e.message); })
      .then(function () { S.generating = false; renderMain(true); });
  }
  // A theme's items (owner, 24 Dec 2026: "the individual feedback buttons need to be more readable and designed better"):
  // the first three as readable rows (number, what it says, status), then "See all n" in the items dialog.
  function refs(ids, title) {
    ids = ids || [];
    if (!ids.length) return null;
    var byId = {}; (S.all || []).forEach(function (i) { byId[i.id] = i; });
    var ul = h('ul', { class: 'refs2' });
    ids.slice(0, 3).forEach(function (id) {
      var i = byId[id];
      ul.appendChild(h('li', {}, [h('button', { class: 'ref2', type: 'button', onclick: function () { openItem(id); } }, [
        h('span', { class: 'id', text: '#' + id }),
        h('span', { class: 'txt', text: i ? clipWords(i.title || i.message, 90) : 'Open feedback #' + id }),
        i ? statusPill(i.status) : null,
      ])]));
    });
    return h('div', { class: 'refs-wrap' }, [
      h('p', { class: 'refs-h', text: ids.length + ' item' + (ids.length === 1 ? '' : 's') }), ul,
      ids.length > 3 ? h('button', { class: 'btn ghost refs-all', type: 'button', text: 'See all ' + ids.length, onclick: function () { idsModal(title || 'Theme', ids); } }) : null,
    ]);
  }
  /** The items of a theme in the items dialog (the stat blocks' dialog). */
  function idsModal(title, ids) {
    var back = document.activeElement;
    var body = h('div', { class: 'km-body' });
    var dlg = h('dialog', { class: 'km', 'aria-labelledby': 'km-h' }, [
      h('div', { class: 'km-head' }, [h('h2', { id: 'km-h', text: title }), h('button', { class: 'btn ghost km-x', type: 'button', 'aria-label': 'Close', html: ICONS.x, onclick: function () { dlg.close(); } })]), body]);
    dlg.addEventListener('close', function () { if (dlg.__parked) return; dlg.remove(); if (back && back.focus && document.body.contains(back)) back.focus({ preventScroll: true }); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    document.body.appendChild(dlg); dlg.showModal();
    (S.all ? Promise.resolve(S.all) : loadAllItems()).then(function (all) {
      dlg.__rebuild = function (a) {
        var byId = {}; a.forEach(function (i) { byId[i.id] = i; });
        itemsList(body, ids.map(function (id) { return byId[id]; }).filter(Boolean), 'The feedback in this theme.', dlg);
      };
      dlg.__rebuild(all);
    }).catch(function (e) { body.appendChild(h('p', { class: 'meta', text: e.message || 'Couldn\'t load the feedback.' })); });
  }
  function themeCard(t) {
    return h('div', { class: 'theme' }, [
      h('h3', {}, [t.title, h('span', { class: 'impact ' + (t.impact || 'low'), text: (t.impact || 'low') + ' impact' })]),
      h('p', { text: t.summary }),
      t.recommendation ? h('div', { class: 'rec' }, [h('b', { text: 'Recommendation: ' }), t.recommendation]) : null,
      refs(t.item_ids, t.title),
    ]);
  }
  // ------------------------------------------------------------- report & action plan
  // Owner, 24 Dec 2026: "once I use the AI to summarize the feedback I should have the ability to look at a full report,
  // sort by item and/or project that's being commented on, and be provided an action plan … agree to the plan, suggest
  // modifications … export directions for an agent to fix it and or a report for humans". The plan and its state live
  // in the summary (src/api.js summaryPlan); the report groups every open item; the exports are built here.
  var REPORT = { group: 'project', sort: 'priority', busy: false };
  var PRIO_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
  function openItems() { return (S.all || S.items || []).filter(function (i) { return CLOSED.indexOf(i.status) < 0; }); }
  function itemKey(i) { return i.asset ? (i.asset_label || i.asset) : (i.path || '/'); }
  function sortItems(list) {
    var by = { priority: function (a, b) { return (PRIO_RANK[a.priority] - PRIO_RANK[b.priority]) || b.score - a.score; }, votes: function (a, b) { return b.score - a.score || b.comment_count - a.comment_count; }, newest: function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); } }[REPORT.sort];
    return list.slice().sort(by);
  }
  /** Groups for the report: by project, by the item commented on (an asset or a page), by both, or by theme. */
  function reportGroups(list) {
    var c = (S.summary && S.summary.content) || {};
    var m = {}; var order = [];
    var put = function (k, label, i) { if (!m[k]) { m[k] = { label: label, items: [] }; order.push(k); } m[k].items.push(i); };
    list.forEach(function (i) {
      var proj = projectName(projectOf(i));
      if (REPORT.group === 'project') put('p:' + projectOf(i), proj, i);
      else if (REPORT.group === 'item') put('i:' + projectOf(i) + ':' + itemKey(i), itemKey(i) + ' · ' + proj, i);
      else if (REPORT.group === 'both') put('b:' + projectOf(i) + ':' + itemKey(i), proj + ' › ' + itemKey(i), i);
      else {
        var t = (c.themes || []).filter(function (th) { return (th.item_ids || []).indexOf(i.id) >= 0; })[0];
        put('t:' + (t ? t.title : '~'), t ? t.title : 'Not in a theme', i);
      }
    });
    return order.map(function (k) { return { label: m[k].label, items: sortItems(m[k].items) }; }).sort(function (a, b) { return b.items.length - a.items.length; });
  }
  function planAction(body) {
    REPORT.busy = true; renderMain(true);
    return api('summary/plan', { method: 'POST', body: body }).then(function (d) { S.summary = d.summary; toast(body.action === 'agree' ? 'Plan agreed' : 'Plan updated'); })
      .catch(function (e) { toast(e.message); }).then(function () { REPORT.busy = false; renderMain(true); });
  }
  function report() {
    var sum = S.summary;
    mainEl.appendChild(head('Report & action plan', 'Every open item, grouped the way you need, and the plan to work through it.', []));
    if (!sum) { mainEl.appendChild(h('div', { class: 'card empty' }, [h('h3', { text: 'Summarise first' }), h('p', { text: 'The report and the plan come from an AI summary of the open feedback.' }), h('button', { class: 'btn primary', type: 'button', html: ICONS.spark + ' Generate summary', onclick: function () { go('themes'); generate(); } })])); return; }
    var c = sum.content; var plan = c.plan || []; var st = c.plan_state || { status: 'proposed', requests: [] };
    var agreed = st.status === 'agreed';
    // The plan
    var steps = h('ol', { class: 'plan' });
    plan.forEach(function (p) {
      steps.appendChild(h('li', {}, [h('div', { class: 'plan-h' }, [h('b', { text: p.step }), h('span', { class: 'pill', text: p.effort + ' effort' }), p.project ? h('span', { class: 'pill site', text: projectName(p.project) }) : null]),
        p.why ? h('p', { class: 'meta', text: p.why }) : null, refs(p.item_ids, p.step)]));
    });
    var note = h('textarea', { class: 'input', rows: '3', placeholder: 'e.g. Do the mobile menu first; leave the ad library for January.', 'aria-label': 'What should change in the plan' });
    var planCard = h('div', { class: 'card plan-card' + (agreed ? ' is-agreed' : '') }, [
      h('h2', {}, ['Action plan', h('span', { class: 'pill ' + (agreed ? 's-done' : 's-new'), text: agreed ? 'Agreed' : 'Proposed' })]),
      agreed ? h('p', { class: 'meta', text: 'Agreed by ' + name(st.agreed_by) + ' · ' + ago(st.agreed_at) + '.' }) : h('p', { class: 'meta', text: 'Read it through, then agree to it or say what should change.' }),
      plan.length ? steps : h('p', { class: 'meta', text: 'This summary has no plan (it was made before plans). Generate a new summary.' }),
      (st.requests || []).length ? h('details', { class: 'plan-reqs' }, [h('summary', { text: 'Changes asked for (' + st.requests.length + ')' }), h('ul', {}, st.requests.map(function (r) { return h('li', {}, [h('b', { text: name(r.by) }), ' · ' + ago(r.at) + ': ', r.note]); }))]) : null,
      plan.length ? h('div', { class: 'plan-acts' }, [
        !agreed ? h('button', { class: 'btn primary', type: 'button', disabled: REPORT.busy, text: 'Agree to the plan', onclick: function () { planAction({ action: 'agree' }); } }) : null,
        h('details', { class: 'plan-change' }, [h('summary', { class: 'btn', text: agreed ? 'Change the plan' : 'Suggest changes' }), h('div', { class: 'plan-form' }, [note,
          h('button', { class: 'btn', type: 'button', disabled: REPORT.busy, text: REPORT.busy ? 'Rewriting the plan…' : 'Rewrite the plan', onclick: function () { if (!note.value.trim()) { note.focus(); return; } planAction({ action: 'revise', note: note.value }); } })])]),
      ]) : null,
      h('div', { class: 'plan-export' }, [h('p', { class: 'refs-h', text: 'Export' }),
        h('button', { class: 'btn', type: 'button', disabled: !agreed, html: ICONS.download + ' Directions for an agent (.md)', onclick: function () { exportPlan('agent'); } }),
        h('button', { class: 'btn', type: 'button', disabled: !agreed, html: ICONS.download + ' Report for people (.html)', onclick: function () { exportPlan('people'); } }),
        h('button', { class: 'btn', type: 'button', disabled: !agreed, html: ICONS.download + ' Both', onclick: function () { exportPlan('agent'); setTimeout(function () { exportPlan('people'); }, 400); } }),
        !agreed ? h('p', { class: 'meta', text: 'Agree to the plan to export it.' }) : null]),
    ]);
    mainEl.appendChild(planCard);
    // The full report
    var items = openItems();
    var opt = function (k, v, l) { return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(REPORT[k] === v), text: l, onclick: function () { REPORT[k] = v; renderMain(true); } }); };
    mainEl.appendChild(h('div', { class: 'card' }, [
      h('h2', { text: 'Full report · ' + items.length + ' open item' + (items.length === 1 ? '' : 's') }),
      h('div', { class: 'report-bar' }, [h('span', { class: 'refs-h', text: 'Group by' }), opt('group', 'project', 'Project'), opt('group', 'item', 'Item'), opt('group', 'both', 'Project and item'), opt('group', 'theme', 'Theme'),
        h('span', { class: 'refs-h', text: 'Sort by' }), opt('sort', 'priority', 'Priority'), opt('sort', 'votes', 'Votes'), opt('sort', 'newest', 'Newest')]),
      h('div', { class: 'report-groups' }, reportGroups(items).map(function (g) {
        return h('details', { class: 'report-g', open: true }, [h('summary', {}, [h('b', { text: g.label }), h('span', { class: 'n', text: String(g.items.length) })]),
          h('ul', { class: 'km-list' }, g.items.map(function (i) {
            return h('li', {}, [h('button', { class: 'km-it', type: 'button', onclick: function () { openItem(i.id); } }, [h('span', { class: 'id', text: '#' + i.id }),
              h('span', { class: 'km-main' }, [h('span', { class: 'meta' }, [prioDot(i.priority), typePill(i), statusPill(i.status), h('span', { class: 'pill site', text: projectName(projectOf(i)) }), h('span', { class: 'by', text: itemKey(i) + ' · ' + name(i.author_email) + ' · ' + ago(i.created_at) })]),
                h('span', { class: 'km-msg', text: clipWords(i.title || i.message, 200) })]),
              h('span', { class: 'km-n', title: 'Agree score', text: (i.score > 0 ? '+' : '') + i.score })])]);
          }))]);
      })),
    ]));
  }
  // ---- the exports (built here, saved as files)
  var escH = function (t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); };
  function byIdMap() { var m = {}; (S.all || S.items || []).forEach(function (i) { m[i.id] = i; }); return m; }
  function saveText(text, name2, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    var a = h('a', { href: url, download: name2 }); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }
  function exportPlan(kind) {
    var c = S.summary.content; var st = c.plan_state || {}; var m = byIdMap(); var day = new Date().toISOString().slice(0, 10);
    var where = function (i) { return projectName(projectOf(i)) + ' · ' + (i.asset ? 'asset ' + itemKey(i) : 'page ' + (i.path || '/')) + (i.url ? ' (' + i.url + ')' : ''); };
    if (kind === 'agent') {
      var L = ['# Directions: work through the agreed feedback plan', '',
        '- From the Yondr feedback tool (' + location.origin + '/admin), exported ' + day + '.',
        '- Plan agreed by ' + name(st.agreed_by) + ' on ' + String(st.agreed_at || '').slice(0, 10) + '. Summary: ' + (c.headline || ''), '',
        '## How to work', '',
        '1. Do the steps in order. Each step lists the feedback items it answers: read every one before changing anything.',
        '2. Work in the right repository for each project (v1 → overyondr-website-v1, v2 → overyondr-website-v2, portal tools → their own repositories); follow that repository\'s CLAUDE.md and ship rules.',
        '3. Keep the Yondr brand and the platform rules. Never invent statistics, quotes or claims.',
        '4. When a step is done, reply on each item it covers in the feedback tool (or list them in your pull request) so the team can resolve them.',
        '5. If a step is unclear or an item contradicts the plan, stop and ask rather than guessing.', '', '## Steps'];
      (c.plan || []).forEach(function (p, n) {
        L.push('', '### ' + (n + 1) + '. ' + p.step, '', '- Why: ' + (p.why || '—'), '- Project: ' + (p.project ? projectName(p.project) : '—') + ' · effort: ' + p.effort, '- Items:');
        (p.item_ids || []).forEach(function (id) { var i = m[id]; L.push(i ? '  - #' + id + ' (' + i.type + ', ' + i.priority + ', votes ' + i.score + ') ' + where(i) + ': ' + String(i.title ? i.title + ': ' : '') + String(i.message || '').replace(/\s+/g, ' ') : '  - #' + id); });
      });
      if ((st.requests || []).length) { L.push('', '## What the team asked to change (already reflected in the steps)', ''); st.requests.forEach(function (r) { L.push('- ' + r.note.replace(/\s+/g, ' ')); }); }
      L.push('', '## The same, as JSON', '', '```json', JSON.stringify({ exported: day, agreed_by: name(st.agreed_by), agreed_at: st.agreed_at || null, headline: c.headline || null,
        plan: (c.plan || []).map(function (p) { return { step: p.step, why: p.why, project: p.project, effort: p.effort, items: (p.item_ids || []).map(function (id) { var i = m[id]; return i ? { id: id, project: projectOf(i), asset: i.asset || null, path: i.path || null, url: i.url || null, type: i.type, priority: i.priority, status: i.status, votes: i.score, text: (i.title ? i.title + ': ' : '') + i.message } : { id: id }; }) }; }) }, null, 2), '```', '');
      saveText(L.join('\n'), 'feedback-plan-for-agent-' + day + '.md', 'text/markdown');
    } else {
      var steps = (c.plan || []).map(function (p, n) {
        return '<li><h3>' + (n + 1) + '. ' + escH(p.step) + '</h3><p class="muted">' + escH(p.why) + ' · ' + escH(p.project ? projectName(p.project) : '') + ' · ' + escH(p.effort) + ' effort</p><ul>' +
          (p.item_ids || []).map(function (id) { var i = m[id]; return '<li><b>#' + id + '</b> ' + (i ? escH(clipWords(i.title || i.message, 220)) + ' <span class="muted">(' + escH(where(i)) + ', ' + escH(PRIORITY[i.priority] || i.priority) + ' priority, ' + i.score + ' votes)</span>' : '') + '</li>'; }).join('') + '</ul></li>';
      }).join('');
      var themes2 = (c.themes || []).map(function (t) { return '<li><b>' + escH(t.title) + '</b> <span class="muted">(' + escH(t.impact) + ' impact, ' + (t.item_ids || []).length + ' items)</span><br>' + escH(t.summary) + '</li>'; }).join('');
      var groups = {}; openItems().forEach(function (i) { var k = projectName(projectOf(i)); (groups[k] = groups[k] || []).push(i); });
      var byProj = Object.keys(groups).map(function (k) { return '<h3>' + escH(k) + ' · ' + groups[k].length + '</h3><ul>' + sortItems(groups[k]).map(function (i) { return '<li><b>#' + i.id + '</b> ' + escH(clipWords(i.title || i.message, 200)) + ' <span class="muted">' + escH(itemKey(i)) + '</span></li>'; }).join('') + '</ul>'; }).join('');
      var html2 = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Feedback plan ' + day + '</title><style>body{font:15px/1.55 -apple-system,"Segoe UI",Inter,Arial,sans-serif;color:#1e1e1e;background:#fafaf5;margin:0}main{max-width:900px;margin:0 auto;padding:32px 20px 64px}h1{font-size:30px;margin:0 0 6px}h2{font-size:22px;margin:36px 0 10px;padding-top:12px;border-top:2px solid #1e1e1e}h3{font-size:16px;margin:14px 0 4px}.muted{color:#5b5b52}.lead{font-size:18px}ol>li{margin:0 0 14px}@media print{h2{break-before:page}}</style></head><body><main>' +
        '<p class="muted">Yondr feedback · the plan</p><h1>What we will do with the feedback</h1><p class="lead">' + escH(c.headline || '') + '</p>' +
        '<p class="muted">Agreed by ' + escH(name(st.agreed_by)) + ' on ' + escH(String(st.agreed_at || '').slice(0, 10)) + ' · from ' + (sum2count()) + ' open items · exported ' + day + '</p>' +
        '<h2>The plan, in order</h2><ol>' + steps + '</ol>' + (themes2 ? '<h2>What people told us</h2><ul>' + themes2 + '</ul>' : '') + '<h2>Every open item, by project</h2>' + byProj + '</main></body></html>';
      saveText(html2, 'feedback-plan-' + day + '.html', 'text/html');
    }
  }
  function sum2count() { return openItems().length; }
  // Owners: let the AI rate the priority of open feedback sent before 25 Dec 2026 (when senders chose it), a batch per click.
  var RATING = false;
  function unrated() { return (S.all || []).filter(function (i) { return CLOSED.indexOf(i.status) < 0 && !i.priority_source; }).length; }
  function rateButton() {
    var n = unrated();
    if (!isOwner() || !n) return null;
    return h('button', { class: 'btn', type: 'button', disabled: RATING, title: 'Open feedback whose priority the sender chose: the AI rates it, a batch at a time. You can overrule any rating.',
      html: ICONS.spark + (RATING ? ' Rating priorities…' : ' Rate priorities with AI (' + n + ')'), onclick: function () {
        RATING = true; renderMain(true);
        api('severity/rate-open', { method: 'POST' }).then(function (d) { toast('Rated ' + d.rated + (d.left ? '; ' + d.left + ' left' : '; all done')); return loadAllItems(); })
          .catch(function (e) { toast(e.message); }).then(function () { RATING = false; sync(); });
      } });
  }
  function themes() {
    var sum = S.summary;
    mainEl.appendChild(head('Themes & summary', 'AI-grouped themes across all open feedback, ranked by impact. Review together and agree what to build.', [
      sum ? h('button', { class: 'btn', type: 'button', html: 'Full report and action plan ' + ICONS.arrow, onclick: function () { go('report'); } }) : null,
      rateButton(),
      h('button', { class: 'btn primary', type: 'button', disabled: S.generating, html: ICONS.spark + (S.generating ? ' Summarising…' : sum ? ' Generate new summary' : ' Generate summary'), onclick: generate }),
    ]));
    if (!sum) { mainEl.appendChild(h('div', { class: 'card empty' }, [h('h3', { text: 'No summary yet' }), h('p', { text: 'Generate one to see themes, quick wins and open questions.' })])); return; }
    var c = sum.content;
    mainEl.appendChild(h('div', { class: 'card summary', style: 'margin-bottom:16px' }, [
      h('h2', { text: 'The overall read' }), h('p', { class: 'headline', text: c.headline || '' }),
      c.sentiment && typeof c.sentiment === 'object' ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fit,minmax(220px,1fr))' },
        Object.keys(c.sentiment).map(function (k) { return h('div', { class: 'theme' }, [h('h3', { text: projectName(k) }), h('p', { text: String(c.sentiment[k] || '—') })]); })) : null,
      h('p', { class: 'meta', style: 'margin:14px 0 0', text: 'Generated ' + ago(sum.created_at) + ' by ' + name(sum.created_by) + ' from ' + sum.item_count + ' open items. AI can be wrong — check the linked items.' }),
    ]));
    var th = h('div', { class: 'themes', style: 'margin-bottom:16px' });
    (c.themes || []).forEach(function (t) { th.appendChild(themeCard(t)); });
    mainEl.appendChild(th);
    mainEl.appendChild(h('div', { class: 'grid two' }, [
      h('div', { class: 'card' }, [h('h2', { text: 'Quick wins' }), h('ul', { class: 'list-plain' }, (c.quick_wins || []).map(function (q) { return h('li', {}, [q.text, refs(q.item_ids, clipWords(q.text, 60))]); }))]),
      h('div', { class: 'card' }, [h('h2', { text: 'Open questions' }), h('ul', { class: 'list-plain' }, (c.open_questions || []).map(function (q) { return h('li', {}, [q.text, refs(q.item_ids, clipWords(q.text, 60))]); }))]),
    ]));
  }

  // ------------------------------------------------------------- people
  // ------------------------------------------------------------- browser errors
  function errors() {
    var d = S.errors || { items: [], byProject: [], days: 7 }, f = S.errorFilters;
    mainEl.appendChild(head('Errors', 'JavaScript errors people’s browsers hit on pages with the feedback widget. No names, no query strings, no email addresses.'));
    function sel(key, label, opts) {
      var s = h('select', { class: 'input', 'aria-label': label, onchange: function () { f[key] = s.value; loadErrors().then(function () { renderMain(true); }); } });
      Object.keys(opts).forEach(function (k) { s.appendChild(h('option', { value: k, text: opts[k], selected: f[key] === k })); });
      return s;
    }
    var projects = { '': 'All projects' };
    d.byProject.forEach(function (p) { projects[p.project] = projectName(p.project); });
    if (f.project) projects[f.project] = projectName(f.project);
    mainEl.appendChild(h('div', { class: 'toolbar' }, [sel('project', 'Project', projects), sel('days', 'Period', { '1': 'Last 24 hours', '7': 'Last 7 days', '30': 'Last 30 days' })]));
    var totals = h('div', { class: 'rows' });
    d.byProject.forEach(function (p) {
      totals.appendChild(h('div', { class: 'errrow' }, [h('b', { text: projectName(p.project) }),
        h('span', { class: 'meta', text: p.n + ' error' + (p.n === 1 ? '' : 's') + ' · ' + p.distinct_errors + ' different · last ' + ago(p.last_seen) })]));
    });
    var table = h('table', { class: 'errtable' }, [h('thead', {}, [h('tr', {}, ['Project', 'Page', 'Error', 'Source', 'Count', 'Last seen'].map(function (c) { return h('th', { scope: 'col', text: c }); }))])]);
    var tbody = h('tbody');
    d.items.forEach(function (e) {
      tbody.appendChild(h('tr', {}, [h('td', { text: projectName(e.project) }), h('td', { class: 'mono', text: e.page_path }), h('td', { text: e.message }),
        h('td', { class: 'mono', text: e.source || '—' }), h('td', { text: String(e.count) }), h('td', { title: e.last_seen + ' (first ' + e.first_seen + ')', text: ago(e.last_seen) })]));
    });
    table.appendChild(tbody);
    mainEl.appendChild(h('div', { class: 'grid' }, [
      h('div', { class: 'card' }, [h('h2', { text: 'By project' }), d.byProject.length ? totals : h('p', { class: 'meta', text: 'No browser errors in this period.' })]),
      h('div', { class: 'card' }, [h('h2', { text: 'Recent errors' }), d.items.length ? h('div', { class: 'tablewrap', tabindex: '0', role: 'region', 'aria-label': 'Recent errors' }, [table]) : h('p', { class: 'meta', text: 'Nothing to show.' })]),
    ]));
  }

  function people() {
    var isOwner = S.me.role === 'owner';
    mainEl.appendChild(head('People & access', 'Admins can see and manage all feedback. Everyone at @overyondr.com can leave feedback.'));
    var list = h('div', { class: 'people' });
    S.admins.forEach(function (a) {
      var canRemove = a.email !== S.me.email && (a.role !== 'owner' || isOwner);
      list.appendChild(h('div', { class: 'person', 'data-email': a.email }, [avatar(a.email), h('span', { class: 'e' }, [h('b', { class: 'pn', text: name(a.email) }), h('span', { class: 'ps', text: a.email })]),
        h('span', { class: 'role ' + a.role, text: a.role }),
        canRemove ? h('button', { class: 'btn danger', type: 'button', text: 'Remove', onclick: function () {
          if (!confirm('Remove ' + a.email + ' as an admin?')) return;
          api('admins', { method: 'DELETE', body: { email: a.email } }).then(function (d) { S.admins = d.admins; toast('Removed ' + a.email); renderMain(true); }).catch(function (e) { toast(e.message); });
        } }) : null]));
    });
    var email = h('input', { class: 'input', type: 'email', 'data-people': true, placeholder: 'Type a name or email', 'aria-label': 'Person to add (name or email)' });
    var role = h('select', { class: 'input', 'aria-label': 'Role' }, [h('option', { value: 'admin', text: 'Admin' }), isOwner ? h('option', { value: 'owner', text: 'Owner (can manage owners)' }) : null]);
    var add = h('button', { class: 'btn primary', type: 'button', text: 'Add admin', onclick: function () {
      api('admins', { method: 'POST', body: { email: email.value, role: role.value } }).then(function (d) { S.admins = d.admins; toast('Added ' + email.value); renderMain(true); }).catch(function (e) { toast(e.message); });
    } });
    email.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !pickerOpen(email)) add.click(); });
    var contrib = h('div', { class: 'people' });
    S.stats.people.forEach(function (p) { contrib.appendChild(h('div', { class: 'person', 'data-email': String(p.k).toLowerCase() }, [avatar(p.k), h('span', { class: 'e' }, [h('b', { class: 'pn' }), h('span', { class: 'ps', text: p.k })]),
      h('button', { class: 'btn', type: 'button', text: p.n + ' item' + (p.n === 1 ? '' : 's'), onclick: function () { S.filters = Object.assign({}, S.filters, { q: p.k, status: '' }); loadItems().then(function () { go('inbox'); }); } })])); });
    mainEl.appendChild(h('div', { class: 'grid two' }, [
      h('div', { class: 'card' }, [h('h2', { text: 'Admins' }), list, h('div', { class: 'addrow' }, [email, role, add])]),
      h('div', { class: 'card' }, [h('h2', { text: 'Contributors' }), S.stats.people.length ? contrib : h('p', { class: 'meta', text: 'No one has left feedback yet.' })]),
    ]));
    if (S.settings) mainEl.appendChild(settingsCard(isOwner));
    applyDirectory(mainEl);
  }

  // Tool settings (owners change them; admins see them). GET/PATCH /api/settings.
  function settingsCard(isOwner) {
    var st = S.settings.settings;
    var vis = h('input', { type: 'checkbox', id: 'set-visibility' });
    vis.checked = st.page_visibility === 'staff';
    vis.disabled = !isOwner;
    vis.addEventListener('change', function () {
      vis.disabled = true;
      api('settings', { method: 'PATCH', body: { page_visibility: vis.checked ? 'staff' : 'own' } }).then(function (d) {
        S.settings = d; toast(vis.checked ? 'Staff now see everyone’s feedback on a page' : 'Staff see only their own feedback again'); renderMain(true);
      }).catch(function (e) { vis.checked = !vis.checked; vis.disabled = false; toast(e.message); });
    });
    // Asset review: who sees the comments on the Asset Library's assets (owner's decision, 7 Dec 2026: everyone, for now).
    var rv = h('input', { type: 'checkbox', id: 'set-review-visibility' });
    rv.checked = st.review_visibility_assets !== 'own';
    rv.disabled = !isOwner;
    rv.addEventListener('change', function () {
      rv.disabled = true;
      api('settings', { method: 'PATCH', body: { review_visibility_assets: rv.checked ? 'everyone' : 'own' } }).then(function (d) {
        S.settings = d; toast(rv.checked ? 'Everyone now sees all comments on assets' : 'Comments on assets: the brand team sees all, others their own'); renderMain(true);
      }).catch(function (e) { rv.checked = !rv.checked; rv.disabled = false; toast(e.message); });
    });
    var mode = S.settings.email_mode;
    return h('div', { class: 'card', style: 'margin-top:16px' }, [h('h2', { text: 'Settings' }),
      h('div', { style: 'display:flex;gap:10px;align-items:flex-start;margin-bottom:12px' }, [rv, h('label', { for: 'set-review-visibility' }, [
        h('b', { text: 'Everyone sees all comments on the Asset Library’s assets' }),
        h('span', { class: 'meta', style: 'display:block', text: 'On (default): every signed-in person sees, replies to and agrees or disagrees with every comment on an asset. Off: Brand admins and owners see all; everyone else their own, threads they were mentioned in and comments assigned to them.' + (isOwner ? '' : ' Only owners can change this.') })])]),
      h('div', { style: 'display:flex;gap:10px;align-items:flex-start' }, [vis, h('label', { for: 'set-visibility' }, [
        h('b', { text: 'Staff can see everyone’s feedback on a page' }),
        h('span', { class: 'meta', style: 'display:block', text: 'Off: people see only their own feedback (default). On: the widget’s “On this page” tab shows everyone’s feedback on the same page or item (names from the directory, never email addresses), and people can +1 instead of sending the same thing again.' + (isOwner ? '' : ' Only owners can change this.') })])]),
      h('p', { class: 'meta', style: 'margin:14px 0 0', text: (mode === 'resend' ? 'Emails: on. '
        : mode === 'outbox' ? 'Emails: staging, so they go to the Outbox (/__staging/outbox), not to anyone’s inbox. '
        : 'Emails: off until the RESEND_API_KEY secret is set on this Worker (README “Emails to people”). ')
        + 'The platform’s email rule: people are emailed only when asked to act (a question, a review, an assignment: right away, at most two reminders) or @mentioned (after 10 minutes, can be turned off); replies and status changes stay in the app, with optional roundups. Each person chooses how and how often in Email settings (asks can’t be turned off).' }),
      h('p', { class: 'meta', style: 'margin:6px 0 0' }, [h('a', { href: '/email', text: 'Your Email settings' })]),
    ]);
  }

  // ------------------------------------------------------------- drawer
  var drawerEl, scrimEl, returnFocus = null;
  // opts.panel: open with that decision's form showing; opts.implement: start Implement straight away.
  function openItem(id, opts) {
    opts = opts || {};
    if (!S.openId) returnFocus = document.activeElement;
    S.panel = opts.panel || null; S.busy = null;
    var implementNow = !!opts.implement;
    S.openId = id; S.detail = null;
    history.replaceState(null, '', '#item-' + id);
    renderDrawer();
    loadDetail(id).then(function () { renderDrawer(); renderMain(true); if (implementNow) implement(S.detail.item, {}); }).catch(function (e) { toast(e.message); closeItem(); });
  }
  function closeItem() {
    var wasId = S.openId;
    S.openId = null; S.detail = null; S.panel = null; S.busy = null;
    if (drawerEl) drawerEl.remove(); if (scrimEl) scrimEl.remove();
    drawerEl = scrimEl = null;
    history.replaceState(null, '', '#' + S.view);
    renderMain(true);
    // A tick later, so the Escape that closed the panel doesn't also close the dialog coming back.
    if (parkedDlg) { returnFocus = null; setTimeout(unparkDialog, 0); return; }
    // Back to what opened the drawer (or its re-rendered twin in the list).
    var back = returnFocus && document.body.contains(returnFocus) ? returnFocus
      : mainEl && (mainEl.querySelector('[data-id="' + wasId + '"]') || mainEl.querySelector('.it, .tile'));
    returnFocus = null;
    if (back && back.focus) back.focus({ preventScroll: true });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var lb = document.querySelector('.lightbox');
    if (lb) { lb.__close(); return; }
    if (S.openId) closeItem();
  });

  function renderDrawer(soft) {
    var first = !drawerEl;
    var prev = drawerEl, active = document.activeElement, fIdx = -1;
    var FSEL = 'button, a[href], input, select, textarea';
    if (prev && active && prev.contains(active)) fIdx = [].indexOf.call(prev.querySelectorAll(FSEL), active);
    var scrollTop = drawerEl ? drawerEl.querySelector('.db').scrollTop : 0;
    var draft = drawerEl && drawerEl.querySelector('.composer textarea') ? drawerEl.querySelector('.composer textarea').value : '';
    if (drawerEl) drawerEl.remove();
    if (!scrimEl) { scrimEl = h('div', { class: 'scrim', onclick: closeItem }); document.body.appendChild(scrimEl); }
    // Slides in once, when it opens; later redraws (refreshes, edits) replace it in place without the animation
    // (owner, 25 Dec 2026: "the side modal is glitching every few seconds").
    drawerEl = h('aside', { class: 'drawer' + (first ? ' enter' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Feedback #' + S.openId });
    document.body.appendChild(drawerEl);
    var d = S.detail;
    var body = h('div', { class: 'db' });
    drawerEl.appendChild(h('div', { class: 'dh' }, [h('h2', { text: '#' + S.openId }), d ? statusPill(d.item.status) : null,
      d && spotOf(d.item).url ? h('a', { class: 'btn', href: spotOf(d.item).url, target: '_blank', rel: 'noopener', html: (spotOf(d.item).exact ? 'Open at this spot ' : 'Open page ') + ICONS.ext }) : null,
      h('button', { class: 'btn x', type: 'button', 'aria-label': 'Close', html: ICONS.close, onclick: closeItem })]));
    drawerEl.appendChild(body);
    function refocus() {
      var onClose = active && active.classList && active.classList.contains('x');
      if (fIdx > -1 && !onClose) { var t = drawerEl.querySelectorAll(FSEL)[fIdx]; if (t) return t.focus({ preventScroll: true }); }
      if (first || (prev && prev.contains(active))) drawerEl.querySelector('.dh .x').focus({ preventScroll: true });
    }
    if (!d) { body.appendChild(h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' })); refocus(); return; }
    var i = d.item;

    function patch(field, value) {
      var b = {}; b[field] = value;
      api('feedback/' + i.id, { method: 'PATCH', body: b }).then(function (nd) { S.detail = nd; renderDrawer(true); sync(); }).catch(function (e) { toast(e.message); });
    }
    function select(field, label, opts, value) {
      var s = h('select', { class: 'input', onchange: function () { patch(field, s.value || null); } });
      Object.keys(opts).forEach(function (k) { s.appendChild(h('option', { value: k, text: opts[k], selected: value === k })); });
      return h('label', {}, [label, s]);
    }
    body.appendChild(decisionArea(i));
    // Sent as critical but not confirmed (owner, 25 Dec 2026: "if it's critical then it's really critical").
    if (i.priority === 'critical' && !i.priority_confirmed_at) body.appendChild(h('div', { class: 'crit-check', role: 'note' }, [
      h('p', {}, [h('b', { text: (i.priority_source === 'ai' ? 'The AI rated this critical' : 'Marked critical by the sender') + '. Is it really critical?' }),
        i.priority_source === 'ai' && i.priority_reason ? ' \u201c' + i.priority_reason + '\u201d' : '', ' It shows as Critical only once an admin confirms it.']),
      h('div', { class: 'crit-acts' }, [
        h('button', { class: 'btn primary', type: 'button', text: 'Yes, it\u2019s critical', onclick: function () { patch('priority', 'critical'); } }),
        h('button', { class: 'btn', type: 'button', text: 'Make it high', onclick: function () { patch('priority', 'high'); } }),
        h('button', { class: 'btn ghost', type: 'button', text: 'Make it normal', onclick: function () { patch('priority', 'normal'); } })]),
    ]));
    var ownerField = personInput({ placeholder: 'Unassigned', title: i.assignee ? name(i.assignee) : 'Type a name to assign; clear to unassign' }, i.assignee, function (v) { patch('assignee', v); });
    body.appendChild(h('div', { class: 'controls' }, [
      select('status', 'Status', statusChoices(i.status), i.status), select('priority', 'Priority', PRIORITY, i.priority),
      select('type', 'Type', TYPES, i.type), h('label', {}, ['Owner', ownerField]),
      TOPICS[projectOf(i)] ? select('topic', 'Part', Object.assign({ '': 'Not set' }, TOPICS[projectOf(i)]), i.topic || '') : null,
    ]));
    // Who set the priority (owner, 25 Dec 2026: senders no longer choose it; the AI rates it, an admin can overrule).
    body.appendChild(h('p', { class: 'prio-why' }, i.priority_source === 'ai'
      ? [h('b', { text: 'Priority rated by AI' + (i.priority_reason ? ': ' : '.') }), i.priority_reason || '', ' Change it above to overrule.']
      : i.priority_source === 'admin' ? [h('b', { text: 'Priority set by an admin.' })]
      : [h('b', { text: 'Priority not rated yet.' }), ' It was sent before the AI rated priorities; set it above.']));

    // Tags
    var tagWrap = h('div', { class: 'tags', style: 'margin-bottom:14px' });
    i.tags.forEach(function (t) { tagWrap.appendChild(h('span', { class: 'tag' }, [t, h('button', { type: 'button', 'aria-label': 'Remove tag ' + t, html: ICONS.x, onclick: function () { patch('tags', i.tags.filter(function (x) { return x !== t; })); } })])); });
    var tagIn = h('input', { placeholder: i.tags.length ? 'Add tag…' : 'Add tags (e.g. navigation, mobile)', 'aria-label': 'Add tag' });
    tagIn.addEventListener('keydown', function (e) { if (e.key === 'Enter' && tagIn.value.trim()) { patch('tags', i.tags.concat([tagIn.value.trim()])); } });
    tagWrap.appendChild(tagIn);
    body.appendChild(tagWrap);

    body.appendChild(whereLine(i));
    body.appendChild(h('div', { class: 'message' }, [
      h('div', { class: 'by' }, [avatar(i.author_email), h('b', { text: name(i.author_email) }), h('span', { text: '· ' + ago(i.created_at) }), typePill(i), h('span', { class: 'pill site', text: projectName(projectOf(i)) }), assetPill(i), topicPill(i)]),
      i.message,
    ]));

    if (d.attachments.length) {
      var shots = h('div', { class: 'shots' });
      d.attachments.forEach(function (a) {
        var src = API + 'attachments/' + a.id;
        var thumb = h('button', { type: 'button', 'aria-label': 'Enlarge screenshot', onclick: function () {
          var lb = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Screenshot', onclick: function () { lb.__close(); } }, [
            h('button', { class: 'btn x', type: 'button', 'aria-label': 'Close', html: ICONS.close }),
            h('img', { src: src, alt: 'Screenshot' })]);
          lb.__close = function () { lb.remove(); thumb.focus({ preventScroll: true }); };
          document.body.appendChild(lb);
          lb.querySelector('.x').focus();
        } }, [h('img', { src: src, alt: 'Screenshot', loading: 'lazy' })]);
        shots.appendChild(thumb);
      });
      body.appendChild(shots);
    }

    // Votes
    var mine = (d.votes.filter(function (v) { return v.email === S.me.email; })[0] || {}).value || 0;
    function castVote(v) { api('feedback/' + i.id + '/vote', { method: 'POST', body: { value: mine === v ? 0 : v } }).then(function () { return loadDetail(i.id); }).then(function () { renderDrawer(true); sync(); }); }
    var ups = d.votes.filter(function (v) { return v.value > 0; }), downs = d.votes.filter(function (v) { return v.value < 0; });
    body.appendChild(h('div', { class: 'votes' }, [
      h('button', { class: 'vote up', type: 'button', 'aria-pressed': mine === 1 ? 'true' : 'false', html: ICONS.up + ' Agree ' + ups.length, onclick: function () { castVote(1); } }),
      h('button', { class: 'vote down', type: 'button', 'aria-pressed': mine === -1 ? 'true' : 'false', html: ICONS.down + ' Disagree ' + downs.length, onclick: function () { castVote(-1); } }),
      h('span', { class: 'voters' }, ups.concat(downs).map(function (v) { return avatar(v.email); })),
    ]));

    // Context
    var c = i.context || {};
    var ctx = h('dl', { class: 'ctx' });
    function row(k, v) { if (v) { ctx.appendChild(h('dt', { text: k })); ctx.appendChild(h('dd', {}, [v])); } }
    row('Project', h('span', {}, [projectName(projectOf(i)), ' ', h('button', { class: 'linkbtn', type: 'button', text: 'All feedback here', onclick: function () { S.filters = Object.assign({}, S.filters, { project: projectOf(i), asset: '', q: '', status: '' }); dropParked(); closeItem(); loadItems().then(function () { go('inbox'); }); } })]));
    if (i.asset) row('Asset', h('span', {}, [h('b', { text: i.asset_label || i.asset }), i.asset_label ? h('code', { style: 'margin-left:6px', text: i.asset }) : null, ' ',
      assetLinkOf(i) ? h('a', { href: assetLinkOf(i), target: '_blank', rel: 'noopener', text: 'Open the asset' }) : null, assetLinkOf(i) ? ' · ' : null,
      h('button', { class: 'linkbtn', type: 'button', text: 'All feedback on it', onclick: function () { S.filters = Object.assign({}, S.filters, { project: projectOf(i), asset: i.asset, q: '', status: '' }); dropParked(); closeItem(); loadItems().then(function () { go('inbox'); }); } })]));
    // Pinned comments: a small drawing of the page with the spot, the text, and the link that opens it on the asset.
    if (i.anchor) row('Spot', spotThumb(i));
    else if (i.asset && projectOf(i) === 'assets') row('Spot', h('span', { style: 'color:var(--muted)', text: 'General (no exact spot)' }));
    if (/^https?:\/\//.test(i.url || '')) row('Page', h('a', { href: i.url, target: '_blank', rel: 'noopener', text: i.path || i.url }));
    row('Page title', i.page_title);
    var sec = i.section;
    if (sec) row('Section', h('span', {}, [h('b', { text: sectionName(i) }),
      sec.trail && sec.trail.length > 1 ? h('div', { style: 'color:var(--muted)', text: sec.trail.join(' › ') }) : null,
      h('div', { style: 'color:var(--muted)' }, [
        sec.index && sec.count ? 'Section ' + sec.index + ' of ' + sec.count + ' on the page' : null,
        sec.at === 'pin' ? (sec.index ? ' · ' : '') + 'where they pointed' : sec.at === 'submit' ? (sec.index ? ' · ' : '') + 'in view when they sent it' : sec.at === 'open' ? (sec.index ? ' · ' : '') + 'in view when they opened feedback' : null]),
      sec.selector ? h('code', { text: sec.selector }) : null]));
    if (c.pinned) row('Pointed at', h('span', {}, [h('code', { text: c.pinned.selector }), c.pinned.text ? h('div', { style: 'color:var(--muted)', text: '“' + c.pinned.text + '”' }) : null]));
    if (c.viewport) row('Screen', c.viewport.w + ' × ' + c.viewport.h + (c.viewport.dpr > 1 ? ' @' + c.viewport.dpr + 'x' : '') + (c.scroll ? ' · scrolled ' + c.scroll.y + 'px' : ''));
    if (c.userAgent) row('Browser', browser(c.userAgent));
    // Auto-fix: Yondr Ops triages every item (only objective bugs can be fixed automatically). Status, timeline,
    // "Mark objective / subjective" and Revert live in Ops.
    row('Auto-fix', h('span', {}, [h('a', { href: OPS + '/#autofix/feedback/' + i.id, target: '_blank', rel: 'noopener', html: 'Auto-fix status in Ops ' + ICONS.ext }),
      h('div', { style: 'color:var(--muted)', text: 'Objective bugs can be fixed automatically. Anything else is built when an owner chooses Implement (and approves the change in Ops).' })]));
    body.appendChild(ctx);

    // Discussion
    body.appendChild(h('div', { class: 'sec', text: 'Discussion' }));
    if (!d.comments.length) body.appendChild(h('p', { style: 'color:var(--muted);margin:0 0 12px', text: 'No comments yet. Start the conversation — replies are visible to ' + name(i.author_email) + ' unless marked as an internal note.' }));
    d.comments.forEach(function (cm) {
      body.appendChild(h('div', { class: 'cm' + (cm.internal ? ' internal' : '') }, [avatar(cm.author_email), h('div', { class: 'bubble' }, [
        h('div', { class: 'who' }, [name(cm.author_email), cm.internal ? h('span', { text: 'Internal note' }) : cm.kind === 'question' ? h('span', { text: 'Question to the author' }) : null, h('span', { text: ago(cm.created_at) })]),
        h('p', { text: cm.body }),
      ])]));
    });
    var ta = h('textarea', { class: 'input', placeholder: 'Write a reply… (' + MOD + ' Enter to send)', 'aria-label': 'Comment' });
    ta.value = draft;
    var internal = h('input', { type: 'checkbox' }); internal.checked = S.internal;
    internal.addEventListener('change', function () { S.internal = internal.checked; });
    var send = h('button', { class: 'btn primary', type: 'button', text: 'Send', onclick: function () {
      if (!ta.value.trim()) return;
      send.disabled = true;
      api('feedback/' + i.id + '/comments', { method: 'POST', body: { body: ta.value, internal: internal.checked } }).then(function (nd) { ta.value = ''; S.detail = nd; renderDrawer(true); sync(); })
        .catch(function (e) { send.disabled = false; toast(e.message); });
    } });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send.click(); });
    body.appendChild(h('div', { class: 'composer' }, [ta, h('div', { class: 'row' }, [
      h('label', { class: 'toggle' }, [internal, 'Internal note (team only)']), send])]));

    // Activity
    body.appendChild(h('div', { class: 'sec', text: 'History' }));
    var tl = h('div', { class: 'timeline' });
    d.activity.slice().reverse().forEach(function (a) { tl.appendChild(event(a)); });
    body.appendChild(tl);
    body.appendChild(h('div', { style: 'margin-top:28px' }, [h('button', { class: 'btn danger', type: 'button', text: 'Delete feedback', onclick: function () {
      if (!confirm('Delete #' + i.id + ' and its screenshots and comments? This can’t be undone.')) return;
      api('feedback/' + i.id, { method: 'DELETE' }).then(function () { toast('Deleted #' + i.id); if (S.all) S.all = S.all.filter(function (x) { return x.id !== i.id; }); closeItem(); sync(); });
    } })]));
    if (soft) body.scrollTop = scrollTop;
    refocus();
  }

  // ------------------------------------------------------------- owner decisions (src/decisions.js)
  function statusChoices(current) {
    var o = {};
    Object.keys(STATUS).forEach(function (k) {
      if (k === current || (k !== 'implementing' && (OWNER_STATUSES.indexOf(k) < 0 || isOwner()))) o[k] = STATUS[k];
    });
    return o;
  }
  function stepLabel(state) {
    var st = STEPS.filter(function (x) { return x[0] === state; })[0];
    return st ? st[1] : { failed: 'Couldn’t be built automatically', with_team: 'With the team', cancelled: 'Cancelled', rejected: 'Not accepted in Ops', reverted: 'Undone',
      questions: 'Waiting for your answers', forbidden: 'Needs the team', no_workflow: 'Needs the team', needs_workflow_update: 'Needs the team', no_repo: 'Needs the team',
      switched_off: 'Builder switched off', changed: 'Page changed: your call', already_fixed: 'Already fixed' }[state] || state;
  }
  function decideCall(i, body, okMsg) {
    S.busy = body.action === 'implement' ? (body.mode === 'team' ? 'Sending it to the team…' : (body.answers && body.answers.length) || body.validity_ack ? 'Thanks. Checking the brief and starting the build…' : 'Checking it’s still valid and clear enough to build…') : 'Saving…';
    renderDrawer(true);
    return api('feedback/' + i.id + '/decision', { method: 'POST', body: body }).then(function (nd) {
      S.detail = nd; S.busy = null;
      if (body.action !== 'implement') S.panel = null;
      renderDrawer(true); sync();
      if (okMsg) toast(okMsg);
    }).catch(function (e) { S.busy = null; renderDrawer(true); toast(e.message); });
  }
  function implement(i, extra) { S.panel = 'implement'; return decideCall(i, Object.assign({ action: 'implement' }, extra || {})); }
  function checkAgain(i) {
    S.busy = 'Checking whether this still applies…'; renderDrawer(true);
    api('feedback/' + i.id + '/check', { method: 'POST' }).then(function (nd) {
      S.detail = nd; S.busy = null; renderDrawer(true); sync();
      toast(nd.item.status === 'already_fixed' ? 'Checked: it\u2019s been fixed, so it was closed' : 'Checked');
    }).catch(function (e) { S.busy = null; renderDrawer(true); toast(e.message); });
  }
  function decisionArea(i) {
    var box = h('section', { class: 'decision', 'aria-label': 'Decision' });
    var owner = isOwner();
    if (S.busy) {
      box.appendChild(h('div', { class: 'busy', role: 'status' }, [h('span', { class: 'spinner small', 'aria-hidden': 'true' }), S.busy]));
      return box;
    }
    // implement_state is the one source of the step shown; implement (implement_json) only adds links and messages.
    var state = i.implement_state, info = i.implement || {};
    var inSteps = STEPS.some(function (x) { return x[0] === state; });
    var building = i.status === 'implementing';
    if (owner && undecided(i) && !building) {
      box.appendChild(h('div', { class: 'decide', role: 'group', 'aria-label': 'Decide' }, [
        h('button', { type: 'button', class: 'btn primary', 'aria-pressed': S.panel === 'implement' ? 'true' : 'false', text: 'Implement', onclick: function () { implement(i); } }),
        h('button', { type: 'button', class: 'btn', 'aria-pressed': S.panel === 'later' ? 'true' : 'false', text: 'Later', onclick: function () { S.panel = 'later'; renderDrawer(true); } }),
        h('button', { type: 'button', class: 'btn', 'aria-pressed': S.panel === 'deny' ? 'true' : 'false', text: 'Deny', onclick: function () { S.panel = 'deny'; renderDrawer(true); } }),
        h('button', { type: 'button', class: 'btn', 'aria-pressed': S.panel === 'reject' ? 'true' : 'false', text: 'Reject', onclick: function () { S.panel = 'reject'; renderDrawer(true); } }),
      ]));
    } else if (CLOSED.indexOf(i.status) >= 0 && i.status !== 'done') {
      var what = i.status === 'later' ? 'Parked' + (i.remind_on ? ' · reminder on ' + i.remind_on : ' · no reminder')
        : i.status === 'wont_do' ? 'Denied' + (i.decision_reason ? ': “' + clipWords(i.decision_reason, 120) + '”' : '')
        : i.status === 'rejected' ? 'Rejected · ' + (REJECT[i.reject_category] || 'no reason given') + (i.duplicate_of ? ' of #' + i.duplicate_of : '')
        : 'Already fixed (the “Still valid?” check)';
      box.appendChild(h('div', { class: 'decided' }, [h('span', { text: what + (i.decided_at ? ' · ' + ago(i.decided_at) : '') }),
        owner ? h('button', { type: 'button', class: 'btn sm', text: 'Reopen', onclick: function () { decideCall(i, { action: 'reopen' }, 'Back in review'); } }) : null]));
    }
    // Progress of an Implement (or of an automatic fix of an objective bug, kind "triage").
    if ((inSteps && (building || state === 'live' || info.kind === 'triage')) || (['failed', 'with_team', 'rejected', 'reverted'].indexOf(state) >= 0 && i.status !== 'new')) box.appendChild(progress(i, state, info));
    if (owner && S.panel === 'implement' && !building) box.appendChild(implementPanel(i, state, info));
    if (owner && S.panel === 'later' && undecided(i)) box.appendChild(laterPanel(i));
    if (owner && S.panel === 'deny' && undecided(i)) box.appendChild(denyPanel(i));
    if (owner && S.panel === 'reject' && undecided(i)) box.appendChild(rejectPanel(i));
    box.appendChild(validityCard(i));
    return box;
  }
  function panel(title, kids) { return h('div', { class: 'panel' }, [h('h3', { text: title })].concat(kids)); }
  function actions(primary, primaryText, extra) {
    return h('div', { class: 'panel-actions' }, [h('button', { type: 'button', class: 'btn primary', text: primaryText, onclick: primary })].concat(extra || [],
      [h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: function () { S.panel = null; renderDrawer(true); } })]));
  }
  function field(label, input, hint) { return h('label', { class: 'field' }, [h('span', { class: 'fl', text: label }), input, hint ? h('span', { class: 'hint', text: hint }) : null]); }
  function denyPanel(i) {
    var ta = h('textarea', { class: 'input', rows: 3, placeholder: 'Thanks for this. We’ve looked at it carefully and decided not to go ahead with it.' });
    return panel('Deny: we won’t do this', [
      h('p', { class: 'meta', text: 'It’s a fair point, but you’ve decided not to do it. The author is told kindly, by email (at most one an hour; they can turn emails off).' }),
      field('Reason for the author (optional; they’ll see it)', ta),
      actions(function () { decideCall(i, { action: 'deny', reason: ta.value }, 'Denied. The author will hear kindly.'); }, 'Deny'),
    ]);
  }
  function laterPanel(i) {
    var today = new Date().toISOString().slice(0, 10);
    var date = h('input', { class: 'input', type: 'date', min: today });
    var plus = function (days) { return new Date(Date.now() + days * 864e5).toISOString().slice(0, 10); };
    var chips = h('div', { class: 'quick' }, [['In a week', 7], ['In a month', 30], ['In 3 months', 91]].map(function (c) {
      return h('button', { type: 'button', class: 'chip', text: c[0], onclick: function () { date.value = plus(c[1]); } });
    }).concat([h('button', { type: 'button', class: 'chip', text: 'No reminder', onclick: function () { date.value = ''; } })]));
    var note = h('input', { class: 'input', type: 'text', placeholder: 'e.g. after launch' });
    return panel('Later: park it', [
      h('p', { class: 'meta', text: 'Parked items leave the active queue. Nobody is emailed. Yondr Ops reminds the owners on the date you pick.' }),
      field('Remind me on (optional)', date), chips, field('Note for the team (optional)', note),
      actions(function () { decideCall(i, { action: 'later', remind_on: date.value || null, note: note.value }, date.value ? 'Parked until ' + date.value : 'Parked'); }, 'Park it'),
    ]);
  }
  function rejectPanel(i) {
    var chosen = null, dup = h('input', { class: 'input', type: 'number', min: 1, inputmode: 'numeric', placeholder: 'Item number' });
    var dupWrap = field('Duplicate of #', dup);
    dupWrap.hidden = true;
    var radios = h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Why it isn’t actionable' }, Object.keys(REJECT).map(function (k) {
      var r = h('input', { type: 'radio', name: 'reject-' + i.id, value: k, onchange: function () { chosen = k; dupWrap.hidden = k !== 'duplicate'; } });
      return h('label', { class: 'choice' }, [r, REJECT[k]]);
    }));
    var note = h('input', { class: 'input', type: 'text', placeholder: 'Only the team sees this' });
    return panel('Reject: not actionable', [
      h('p', { class: 'meta', text: 'The author gets a kind, plain reply for the reason you choose. Your note stays with the team.' }),
      radios, dupWrap, field('Note for the team (optional)', note),
      actions(function () {
        if (!chosen) { toast('Choose why it isn’t actionable.'); return; }
        decideCall(i, { action: 'reject', category: chosen, duplicate_of: chosen === 'duplicate' && dup.value ? Number(dup.value) : null, note: note.value }, 'Rejected');
      }, 'Reject'),
    ]);
  }
  // Implement: the questions (multiple choice + free text), the prompts ("Send it to the team instead?"), the estimate.
  function implementPanel(i, state, info) {
    var kids = [];
    if (state === 'questions' && info.questions && info.questions.length) {
      var answers = {};
      kids.push(h('p', { class: 'meta', text: info.message || 'A few quick questions, so it’s built exactly right.' }));
      var form = h('form', { class: 'qform', onsubmit: function (e) { e.preventDefault(); } });
      info.questions.forEach(function (q) {
        var fs = h('fieldset', { class: 'q' }, [h('legend', { text: q.text })]);
        var other = h('input', { class: 'input', type: 'text', 'aria-label': 'Your own answer to: ' + q.text, placeholder: (q.options || []).length ? 'Or in your own words…' : 'Your answer' });
        other.addEventListener('input', function () { if (other.value.trim()) { answers[q.id] = other.value.trim(); fs.querySelectorAll('input[type=radio]').forEach(function (r) { r.checked = false; }); } });
        (q.options || []).forEach(function (o) {
          fs.appendChild(h('label', { class: 'choice' }, [h('input', { type: 'radio', name: 'q-' + i.id + '-' + q.id, value: o, onchange: function () { answers[q.id] = o; other.value = ''; } }), o]));
        });
        fs.appendChild(other);
        form.appendChild(fs);
      });
      var confirm = h('input', { type: 'checkbox', id: 'interp-' + i.id });
      if (info.interpretation) form.appendChild(h('div', { class: 'interp' }, [h('span', { class: 'fl', text: 'What I’d build' }), h('p', { text: info.interpretation }),
        h('label', { class: 'choice', for: 'interp-' + i.id }, [confirm, 'Yes, that’s it'])]));
      var note = h('input', { class: 'input', type: 'text', placeholder: 'Anything else the builder should know? (optional)' });
      form.appendChild(note);
      kids.push(form);
      kids.push(actions(function () {
        var list = Object.keys(answers).map(function (k) { return { id: k, answer: answers[k] }; });
        if (!list.length && !confirm.checked) { toast('Answer at least one question, or confirm what I’d build.'); return; }
        implement(i, { answers: list, confirmed: confirm.checked, note: note.value });
      }, 'Build it'));
    } else if (state === 'changed') {
      kids.push(h('p', { text: info.message || 'The page changed since this feedback was left, so it may no longer apply.' }));
      kids.push(actions(function () { implement(i, { validity_ack: true }); }, 'Implement anyway', [h('button', { type: 'button', class: 'btn', text: 'Reject it instead', onclick: function () { S.panel = 'reject'; renderDrawer(true); } })]));
    } else if (['forbidden', 'no_workflow', 'needs_workflow_update', 'no_repo'].indexOf(state) >= 0) {
      kids.push(h('p', { text: info.message || 'The automatic builder can’t take this one. Send it to the team instead?' }));
      kids.push(actions(function () { implement(i, { mode: 'team', reason: state }); }, 'Send it to the team'));
    } else if (state === 'switched_off') {
      kids.push(h('p', { text: info.message }));
      kids.push(actions(function () { implement(i, { mode: 'team', reason: state }); }, 'Send it to the team', [h('a', { class: 'btn', href: OPS + '/#settings', target: '_blank', rel: 'noopener', html: 'Settings in Ops ' + ICONS.ext })]));
    } else {
      kids.push(h('p', { class: 'meta', text: 'Implement checks the item is still valid, asks you anything that’s unclear, then the builder makes the change. You approve it in Ops before it goes live.' }));
      kids.push(actions(function () { implement(i); }, state ? 'Try again' : 'Start'));
    }
    if (info.estimate && info.estimate.line) kids.push(h('p', { class: 'meta est', text: 'Cost: ' + info.estimate.line }));
    return panel(state === 'questions' ? 'Implement: a few questions' : 'Implement', kids);
  }
  // Live progress: Queued → Building → Ready for your approval → Publishing → Live.
  function progress(i, state, info) {
    var idx = -1;
    STEPS.forEach(function (s, k) { if (s[0] === state) idx = k; });
    var ol = h('ol', { class: 'steps' }, STEPS.map(function (s, k) {
      return h('li', { class: k < idx ? 'done' : k === idx ? 'now' : '', 'aria-current': k === idx ? 'step' : null }, [h('span', { class: 'dot', 'aria-hidden': 'true' }), s[1]]);
    }));
    var links = [];
    if (state === 'awaiting_approval') links.push(h('a', { class: 'btn primary', href: OPS + '/#autofix/' + (info.autofix_id || ('feedback/' + i.id)), target: '_blank', rel: 'noopener', html: 'Review and approve in Ops ' + ICONS.ext }));
    else if (info.autofix_id) links.push(h('a', { class: 'btn sm', href: OPS + '/#autofix/' + info.autofix_id, target: '_blank', rel: 'noopener', html: 'Timeline in Ops ' + ICONS.ext }));
    if (info.pr_url) links.push(h('a', { class: 'btn sm', href: info.pr_url + '/files', target: '_blank', rel: 'noopener', html: 'See the change ' + ICONS.ext }));
    if (info.issue_url && state === 'with_team') links.push(h('a', { class: 'btn sm', href: info.issue_url, target: '_blank', rel: 'noopener', html: 'The team’s issue ' + ICONS.ext }));
    var head = idx >= 0 ? stepLabel(state) : stepLabel(state);
    return h('div', { class: 'progress' + (idx < 0 ? ' off' : '') }, [
      h('div', { class: 'fl', text: 'Implement' }),
      idx >= 0 ? ol : h('p', { class: 'state', text: head }),
      info.message && idx < 0 ? h('p', { class: 'meta', text: info.message }) : null,
      state === 'awaiting_approval' ? h('p', { class: 'meta', text: 'The change passed its checks. Nothing goes live until you approve it in Ops.' }) : null,
      links.length ? h('div', { class: 'panel-actions' }, links) : null,
      state === 'failed' && isOwner() ? h('button', { type: 'button', class: 'btn sm', text: 'Try Implement again', onclick: function () { implement(i); } }) : null,
    ]);
  }
  // "Still valid?": the latest check, its evidence and time; Check again.
  // "Still valid?" in plain words (owner, 25 Dec 2026: "the text shown after the check needs to be written for someone with
  // no code experience … Changed shouldn't be the tag … just say checked with a date and then provide a summary and the
  // ability to close it or they need to address it further"). No verdict tag: the date, what was found, two choices.
  function checkedOn(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function validityCard(i) {
    var v = i.validity;
    var open = CLOSED.indexOf(i.status) < 0;
    var fu = v && v.followup;
    var kids = [h('div', { class: 'vhead' }, [h('span', { class: 'fl', text: v ? 'Checked ' + checkedOn(v.checked_at) : 'Is this still an issue?' }),
      h('button', { type: 'button', class: 'btn sm', text: v ? 'Check again' : 'Check now', onclick: function () { checkAgain(i); } })])];
    if (!v) kids.push(h('p', { class: 'meta', text: 'Check whether this has been dealt with since it was reported.' }));
    if (v && v.summary) kids.push(h('p', { class: 'vsum', text: v.summary }));
    if (v && open && !fu) kids.push(h('div', { class: 'vacts' }, [
      h('button', { type: 'button', class: 'btn primary sm', text: 'Close it: it\u2019s resolved', onclick: function () { patchItem(i, { status: 'done' }, 'Closed as resolved'); } }),
      h('button', { type: 'button', class: 'btn sm', text: 'It still needs work', onclick: function () { patchItem(i, { validity_followup: 'needs_work' }, 'Kept open: still needs work'); } })]));
    if (v && fu) kids.push(h('p', { class: 'meta', text: 'Kept open by ' + name(fu.by) + ' on ' + checkedOn(fu.at) + ': it still needs work.' }));
    var how = [].concat(v && v.evidence ? v.evidence : []);
    if (v && (how.length || (v.commits && v.commits.length))) kids.push(h('details', { class: 'vhow' }, [h('summary', { text: 'How this was checked' }),
      how.length ? h('ul', { class: 'evidence' }, how.map(function (e) { return h('li', { text: e }); })) : null,
      v.commits && v.commits.length ? h('div', { class: 'commits' }, v.commits.map(function (c) { return c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener', text: clipWords(c.message, 70) + ' · ' + String(c.date).slice(0, 10) }) : null; })) : null]));
    return h('div', { class: 'validity' }, kids);
  }
  function patchItem(i, body, okMsg) {
    api('feedback/' + i.id, { method: 'PATCH', body: body }).then(function (nd) { S.detail = nd; renderDrawer(true); sync(); toast(okMsg); }).catch(function (e) { toast(e.message); });
  }
  function browser(ua) {
    var b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    var os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
    return b + (os ? ' on ' + os : '');
  }

  window.addEventListener('hashchange', function () {
    var v = location.hash.replace('#', '');
    var m = /^item-(\d+)$/.exec(v);
    if (m) { if (parseInt(m[1], 10) !== S.openId) openItem(parseInt(m[1], 10)); return; }
    if (v === 'later') { S.filters.status = 'later'; S.view = 'inbox'; loadItems().then(render); return; }
    if (v && v !== S.view && ['overview', 'inbox', 'board', 'themes', 'report', 'people'].indexOf(v) >= 0) { S.view = v; render(); }
  });
  boot();
})();
