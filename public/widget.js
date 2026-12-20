/*
 * Yondr feedback widget: https://feedback.overyondrdev.com/widget.js
 *
 *   <script src="https://feedback.overyondrdev.com/widget.js" data-project="ads" defer></script>
 *
 * Optional attributes: data-project (default: the host's first label; overyondrdev.com/www = "portal"),
 * data-asset + data-asset-label (a default item the feedback is about), data-toolbar="website" (the website preview
 * toolbar + tour), data-position="right" | "left" | "none" (where the launcher tab sits; "none" = no tab),
 * data-errors="off" (don't report this page's JavaScript errors; on by default, see "Browser errors" in the README).
 * JS API: window.YondrFeedback.open({ asset, assetLabel, type }), .close(), .setAsset(id, label), .setProject(name),
 * .setPosition("right" | "left" | "none").
 * Any element with data-yfb-open (and optional data-yfb-asset / data-yfb-asset-label / data-yfb-type) opens it.
 *
 * Self-contained (no dependencies), rendered in a Shadow DOM so it never inherits or leaks site styles.
 * API and assets come from the origin this script was loaded from; identity is the Yondr sign-in cookie
 * (sent because every *.overyondrdev.com host is same-site with feedback.overyondrdev.com).
 */
(function () {
  'use strict';
  if (window.__yondrFeedback) return;
  window.__yondrFeedback = true;

  /* yfb-config:start (pure; tested by test/widget-config.test.js) */
  function readConfig(attr, hostname, src) {
    var ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
    var base = 'https://feedback.overyondrdev.com';
    try { if (src) base = new URL(src).origin; } catch (e) { /* keep the default */ }
    var host = String(hostname || '').toLowerCase();
    var first = host.split('.')[0];
    var fallback = /^(www\.)?overyondrdev\.com$/.test(host) ? 'portal' : ID.test(first) ? first : 'general';
    var p = String(attr('data-project') || '').trim().toLowerCase();
    var pos = String(attr('data-position') || '').trim().toLowerCase();
    function text(v) { v = String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200); return v || null; }
    var asset = text(attr('data-asset'));
    return {
      base: base,
      api: base + '/api/',
      project: ID.test(p) ? p : fallback,
      toolbar: String(attr('data-toolbar') || '').trim().toLowerCase() === 'website' ? 'website' : null,
      position: pos === 'left' || pos === 'none' ? pos : 'right',
      errors: String(attr('data-errors') || '').trim().toLowerCase() !== 'off',
      asset: asset ? { id: asset, label: text(attr('data-asset-label')) } : null,
    };
  }
  /* yfb-config:end */

  /* yfb-errors:start (pure; tested by test/client-errors.test.js) */
  // Browser-error reporting: what may leave the page. Only the error's message and the script URL (no query string or
  // fragment) and line; email addresses removed; never anything a person typed. De-duplicated by message + source;
  // at most `max` different errors per page view (repeats only add to the count).
  function cleanErrText(v, max) {
    // Capped first and linear-time patterns only (see src/client-errors.js), so odd error text can't stall the page.
    var s = String(v == null ? '' : v).slice(0, 2000).replace(/[\u0000-\u001f\u007f]+/g, ' ');
    if (s.indexOf('://') !== -1) s = s.replace(/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s?#'"<>]{0,2000})[?#][^\s'"<>]{0,2000}/gi, '$1');
    if (s.indexOf('@') !== -1) s = s.replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g, '[email]');
    return s.replace(/\s+/g, ' ').trim().slice(0, max || 300);
  }
  function cleanErrSource(url, line, col) {
    var s = String(url || '');
    if (!s) return '';
    try { var u = new URL(s); s = u.protocol === 'http:' || u.protocol === 'https:' ? u.origin + u.pathname : u.protocol; } catch (e) { s = s.split(/[?#]/)[0]; }
    s = cleanErrText(s, 300);
    return line ? s + ':' + (line | 0) + (col ? ':' + (col | 0) : '') : s;
  }
  function errorCollector(max) {
    var seen = {}, distinct = 0, pending = {}, order = [];
    return {
      // Returns true when queued. Errors from browser extensions are ignored.
      add: function (message, url, line, col, path) {
        if (/^(chrome|moz|safari|safari-web|ms-browser)-extension:/i.test(String(url || ''))) return false;
        var msg = cleanErrText(message, 300) || 'Unknown error';
        var src = cleanErrSource(url, line, col);
        var key = msg + '\n' + src;
        if (!seen[key]) {
          if (distinct >= max) return false;
          seen[key] = true; distinct++;
        }
        if (pending[key]) pending[key].count++;
        else { pending[key] = { message: msg, source: src, page_path: cleanErrText(String(path || '/').split(/[?#]/)[0], 300) || '/', count: 1 }; order.push(key); }
        return true;
      },
      // The queued reports (and empty the queue).
      drain: function () { var out = order.map(function (k) { return pending[k]; }); pending = {}; order = []; return out; },
      size: function () { return order.length; },
    };
  }
  function rejectionText(reason) {
    if (reason && typeof reason === 'object' && typeof reason.message === 'string') return 'Unhandled rejection: ' + (reason.name ? reason.name + ': ' : '') + reason.message;
    if (typeof reason === 'string') return 'Unhandled rejection: ' + reason;
    return 'Unhandled rejection (' + (reason === null ? 'null' : typeof reason) + ')';
  }
  function stackSource(stack) {
    var m = /(https?:\/\/[^\s()]+?):(\d+):(\d+)/.exec(String(stack || ''));
    return m ? { url: m[1], line: +m[2], col: +m[3] } : { url: '', line: 0, col: 0 };
  }
  /* yfb-errors:end */

  var me = document.currentScript || document.querySelector('script[src*="/widget.js"][data-project], script[src$="/widget.js"]');
  var CFG = readConfig(function (n) { return me ? me.getAttribute(n) : null; }, location.hostname, me && me.src);
  if (!document.body) document.addEventListener('DOMContentLoaded', boot); else boot();
  if (CFG.errors) reportErrors();

  // Sends this page's JavaScript errors to /api/client-errors every 30 s and when the page is hidden or left.
  // fetch with keepalive (not sendBeacon): the request must carry the sign-in cookie and X-Yondr-Feedback.
  function reportErrors() {
    var MAX = 20, collector = errorCollector(MAX), timer = null, stopped = false;
    function flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (stopped || !collector.size()) return;
      var batch = collector.drain();
      try {
        fetch(CFG.api + 'client-errors', {
          method: 'POST', credentials: 'include', mode: 'cors', keepalive: true,
          headers: { 'content-type': 'application/json', 'x-yondr-feedback': '1' },
          body: JSON.stringify({ project: CFG.project, page_path: batch[0].page_path, errors: batch }),
        }).then(function (r) { if (r.status === 401 || r.status === 403 || r.status === 429) stopped = true; }, function () { /* offline */ });
      } catch (e) { /* never let reporting break the page */ }
    }
    function queue(message, url, line, col) {
      try {
        if (stopped || !collector.add(message, url, line, col, location.pathname)) return;
        if (!timer) timer = setTimeout(flush, 30000);
      } catch (e) { /* ignore */ }
    }
    window.addEventListener('error', function (e) {
      if (!e || typeof e.message !== 'string') return; // resource load errors don't reach window listeners anyway
      queue(e.message, e.filename, e.lineno, e.colno);
    });
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      var at = stackSource(r && r.stack);
      queue(rejectionText(r), at.url, at.line, at.col);
    });
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  }

  function boot() {
  var BASE = CFG.base;
  var API = CFG.api;
  var PROJECT = CFG.project;
  // Website mode (data-toolbar="website"): the V1/V2/V3 preview toolbar, the tour and the version chooser on the portal.
  var WEBSITE = CFG.toolbar === 'website';
  var VERSIONS = ['v1', 'v2', 'v3'];
  var SITE = VERSIONS.indexOf(PROJECT) >= 0 ? PROJECT : 'portal';
  var defaultAsset = CFG.asset;
  var PROJECT_NAMES = { v1: 'V1', v2: 'V2', v3: 'V3', portal: 'Website', ads: 'Ad library', requests: 'Marketing requests', cards: 'Christmas cards' };
  function projectName(p) { return PROJECT_NAMES[p] || p; }
  var TYPES = [
    ['bug', 'Bug', 'Something is broken or not working'],
    ['design', 'Design', 'Layout, visuals, spacing, imagery'],
    ['content', 'Copy', 'Wording, spelling, tone, facts'],
    ['idea', 'Idea', 'A suggestion or improvement'],
    ['question', 'Question', 'Something unclear'],
    ['praise', 'Love it', 'Something that works well'],
    ['other', 'Other', 'Anything else'],
  ];
  // Shown under the message box when the type is Bug (auto-fix may file it as a public GitHub issue).
  var PRIVACY_NOTICE = 'Bug reports may be shared publicly to get them fixed. Please don\u2019t include personal or confidential details (names, emails, phone numbers, client information).';
  var PLACEHOLDER = {
    bug: 'What happened, and what did you expect instead?',
    design: 'What would you change about how this looks?',
    content: 'Which words should change, and to what?',
    idea: 'What’s your idea? What would it improve?',
    question: 'What’s unclear?',
    praise: 'What do you like about this?',
    other: 'What’s on your mind?',
  };
  var STATUS = { new: 'New', reviewing: 'In review', agreed: 'Agreed', planned: 'Planned', in_progress: 'In progress', done: 'Done', wont_do: 'Won’t do', later: 'Later',
    implementing: 'Being built', rejected: 'Closed', already_fixed: 'Already fixed' };
  var ABOUT = [['portal', 'All or general'], ['v1', 'V1'], ['v2', 'V2'], ['v3', 'V3']];
  var PRIORITY = [['low', 'Low'], ['normal', 'Normal'], ['high', 'High'], ['critical', 'Critical']];

  /* yfb-profiles:start (pure; tested by test/widget-profiles.test.js) */
  // Per-project options. A tool can have its own labels for the feedback types (the STORED values stay the seven
  // types above, so the admin, filters and Yondr Ops auto-fix (bugs only) work unchanged), a "Which part?" topic list
  // (stored as `topic`; preselected from the page's route), and `private: true` for tools whose pages show
  // confidential content: then only the route is sent, never the page's title, headings, element text or query string.
  var PROFILES = {
    // Marketing requests (requests.overyondrdev.com): the screens and features of the request portal.
    requests: {
      intro: 'Something broken, confusing or missing in the request portal? Tell the team that builds it.',
      types: [
        ['bug', 'Something\u2019s broken', 'An error, a button that does nothing, a page that won\u2019t load', 'What happened, and what did you expect instead?'],
        ['design', 'Hard to use', 'Confusing, too many steps, hard to find', 'What were you trying to do, and what made it hard?'],
        ['content', 'Wording or help', 'Labels, questions, help text, emails', 'Which words should change, and to what?'],
        ['idea', 'Idea or improvement', 'Something the portal could do better', 'What\u2019s your idea? What would it make easier?'],
        ['question', 'Question', 'Not sure how something works', 'What\u2019s unclear?'],
        ['praise', 'Love it', 'Something that works well', 'What do you like about this?'],
        ['other', 'Other', 'Anything else', 'What\u2019s on your mind?'],
      ],
      topicLabel: 'Which part of the portal?',
      topicNone: 'Not sure / the whole portal',
      topics: [
        ['lists', 'Home, my requests & search'],
        ['new-request', 'New request form'],
        ['request-types', 'Request types & questions'],
        ['request-page', 'Request page & status'],
        ['approvals', 'Approvals'],
        ['conversation', 'Questions & comments'],
        ['files', 'Files & deliverable review'],
        ['notifications', 'Notifications & email'],
        ['queue', 'Work queue'],
        ['reports', 'Reports & export'],
        ['admin', 'People & routing'],
        ['settings', 'Settings'],
      ],
      private: true,
      // The screen a path shows, and the topic it suggests. Only the route: request refs (MR-12) and type ids.
      route: function (path) {
        var p = String(path || '/').replace(/\/+$/, '') || '/', m;
        if (p === '/') return { screen: 'Home', topic: 'lists' };
        if (p === '/new') return { screen: 'New request', topic: 'new-request' };
        if ((m = /^\/new\/([\w-]{1,60})$/.exec(p))) return { screen: 'New request \u00b7 ' + m[1], topic: 'new-request' };
        if ((m = /^\/requests\/(MR-\d{1,9})\/edit$/i.exec(p))) return { screen: 'Edit ' + m[1].toUpperCase(), topic: 'new-request' };
        if ((m = /^\/requests\/(MR-\d{1,9})$/i.exec(p))) return { screen: 'Request ' + m[1].toUpperCase(), topic: 'request-page' };
        if (p === '/requests') return { screen: 'My requests', topic: 'lists' };
        if (p === '/approvals') return { screen: 'Approvals', topic: 'approvals' };
        if (p === '/queue') return { screen: 'Work queue', topic: 'queue' };
        if (p === '/reports') return { screen: 'Reports', topic: 'reports' };
        if ((m = /^\/admin(?:\/(types|audit))?$/.exec(p))) return { screen: 'People & routing' + (m[1] ? (m[1] === 'types' ? ' \u00b7 Routing' : ' \u00b7 Audit log') : ''), topic: 'admin' };
        if (p === '/settings') return { screen: 'Settings', topic: 'settings' };
        if (p === '/help') return { screen: 'Help', topic: null };
        return { screen: 'Marketing requests', topic: null };
      },
    },
    // Christmas cards (cards.overyondrdev.com): the staff list, the card team's admin and the digital card. Private:
    // these pages show client names and addresses, so only the route is sent.
    cards: {
      intro: 'Something broken, confusing or missing in the Christmas card list? Tell the team that builds it.',
      types: [
        ['bug', 'Something\u2019s broken', 'An error, a button that does nothing, a page that won\u2019t load', 'What happened, and what did you expect instead?'],
        ['design', 'Hard to use', 'Confusing, too many steps, hard to find', 'What were you trying to do, and what made it hard?'],
        ['content', 'Wording or help', 'Labels, help text, the prepared messages', 'Which words should change, and to what?'],
        ['idea', 'Idea or improvement', 'Something the list could do better', 'What\u2019s your idea? What would it make easier?'],
        ['question', 'Question', 'Not sure how something works', 'What\u2019s unclear?'],
        ['praise', 'Love it', 'Something that works well', 'What do you like about this?'],
        ['other', 'Other', 'Anything else', 'What\u2019s on your mind?'],
      ],
      topicLabel: 'Which part?',
      topicNone: 'Not sure / the whole list',
      topics: [
        ['my-list', 'My list'],
        ['add-client', 'Add client / address check'],
        ['admin-list', 'Admin list & filters'],
        ['verification', 'Verification messages'],
        ['export', 'Export'],
        ['settings', 'Settings'],
        ['digital-card', 'Digital card'],
        ['other', 'Other'],
      ],
      private: true,
      route: function (path) {
        var p = String(path || '/').replace(/\/+$/, '') || '/';
        if (p === '/' || p === '/list') return { screen: 'My list', topic: 'my-list' };
        if (p === '/admin') return { screen: 'Card team admin', topic: 'admin-list' };
        if (p === '/closed-preview') return { screen: 'Send the digital card', topic: 'digital-card' };
        return { screen: 'Christmas cards', topic: null };
      },
    },
    // Ad library (ads.overyondrdev.com): the parts of the ad library people can give feedback on. Not private: its
    // pages show ad copy and campaign names, which the team needs to see the context.
    ads: {
      intro: 'Something broken, confusing or missing in the ad library? Tell the team that builds it.',
      types: [
        ['bug', 'Something\u2019s broken', 'An error, a button that does nothing, an ad that won\u2019t load or save', 'What happened, and what did you expect instead?'],
        ['design', 'Hard to use', 'Confusing, too many steps, hard to find', 'What were you trying to do, and what made it hard?'],
        ['content', 'Wording or help', 'Labels, help articles, messages', 'Which words should change, and to what?'],
        ['idea', 'Idea or improvement', 'Something the ad library could do better', 'What\u2019s your idea? What would it make easier?'],
        ['question', 'Question', 'Not sure how something works', 'What\u2019s unclear?'],
        ['praise', 'Love it', 'Something that works well', 'What do you like about this?'],
        ['other', 'Other', 'Anything else', 'What\u2019s on your mind?'],
      ],
      topicLabel: 'Which part of the ad library?',
      topicNone: 'Not sure / other',
      topics: [
        ['campaigns', 'Campaigns'],
        ['ads', 'Ads (browsing and details)'],
        ['editor', 'Ads & copy editor (edit, upload, replace)'],
        ['review', 'Review & approvals'],
        ['downloads', 'Downloads & ad copy'],
        ['files', 'Supporting files'],
        ['placements', 'Placements'],
        ['people', 'People & settings'],
      ],
      // The screen a path shows, and the topic it suggests (campaign addresses are slugs, never personal data).
      route: function (path) {
        var p = String(path || '/').replace(/\/+$/, '') || '/', m;
        if (p === '/' || p === '/index.html') return { screen: 'Campaigns', topic: 'campaigns' };
        if (p === '/people') return { screen: 'People', topic: 'people' };
        if (p === '/help' || p === '/help.html') return { screen: 'Help', topic: null };
        if ((m = /^\/c\/([a-z0-9-]{2,160})(?:\/(overview|ads|placements|copy|files|edit))?$/.exec(p))) {
          var tab = m[2] || 'overview';
          var t = { overview: ['Overview', 'campaigns'], ads: ['Ads', 'ads'], copy: ['Copy & specs', 'downloads'], files: ['Files', 'files'],
            placements: ['Placements', 'placements'], edit: ['Edit copy', 'editor'] }[tab];
          return { screen: 'Campaign ' + m[1] + ' \u00b7 ' + t[0], topic: t[1] };
        }
        return { screen: 'Ad library', topic: null };
      },
    },
    // Asset Library (assets.overyondrdev.com): the parts of the library people can give feedback on. Not private: its
    // pages show asset titles, collections and guidance, which the team needs to see the context.
    assets: {
      intro: 'Something broken, confusing or missing in the Asset Library? Tell the team that builds it.',
      types: [
        ['bug', 'Something\u2019s broken', 'An error, a download that fails, a button that does nothing', 'What happened, and what did you expect instead?'],
        ['design', 'Hard to use', 'Confusing, too many steps, hard to find', 'What were you trying to do, and what made it hard?'],
        ['content', 'Wording or help', 'Labels, guidance, messages', 'Which words should change, and to what?'],
        ['idea', 'Idea or improvement', 'Something the library could do better', 'What\u2019s your idea? What would it make easier?'],
        ['question', 'Question', 'Not sure how something works', 'What\u2019s unclear?'],
        ['praise', 'Love it', 'Something that works well', 'What do you like about this?'],
        ['other', 'Other', 'Anything else', 'What\u2019s on your mind?'],
      ],
      topicLabel: 'Which part of the Asset Library?',
      topicNone: 'Not sure / other',
      topics: [
        ['browse', 'Home, search & browsing'],
        ['collections', 'Collections'],
        ['asset', 'Asset pages & guidance'],
        ['download', 'Downloads & sizes'],
        ['fonts', 'Typography & type tester'],
        ['requests', 'Asset requests'],
        ['upload', 'Upload & import'],
        ['review', 'Review & manage'],
        ['insights', 'Insights'],
        ['people', 'People & roles'],
        ['settings', 'Settings & usage'],
      ],
      // The screen a path shows, and the topic it suggests (asset and collection addresses are ids/slugs, never personal data).
      route: function (path) {
        var p = String(path || '/').replace(/\/+$/, '') || '/', m;
        if (p === '/' || p === '/index.html') return { screen: 'Home', topic: 'browse' };
        if (p === '/search') return { screen: 'Search', topic: 'browse' };
        if ((m = /^\/c\/([a-z-]{2,40})$/.exec(p))) return { screen: 'Category ' + m[1], topic: 'browse' };
        if (p === '/collections') return { screen: 'Collections', topic: 'collections' };
        if ((m = /^\/collections\/([a-z0-9-]{1,80})$/.exec(p))) return { screen: 'Collection ' + m[1], topic: 'collections' };
        if ((m = /^\/a\/([a-z0-9]{4,24})$/.exec(p))) return { screen: 'Asset ' + m[1], topic: 'asset' };
        var t = { '/downloads': ['My downloads', 'download'], '/requests': ['Requests', 'requests'], '/upload': ['Upload', 'upload'],
          '/manage': ['Review & manage', 'review'], '/insights': ['Insights', 'insights'], '/people': ['People & roles', 'people'],
          '/settings': ['Settings & usage', 'settings'] }[p];
        if (t) return { screen: t[0], topic: t[1] };
        return { screen: 'Asset Library', topic: null };
      },
    },
  };
  function profileFor(project) { return Object.prototype.hasOwnProperty.call(PROFILES, project) ? PROFILES[project] : null; }
  /* yfb-profiles:end */
  // The current project's options (setProject() switches them).
  var PROFILE, PRIVATE, TOPICS;
  var BASE_TYPES = TYPES, BASE_PLACEHOLDER = PLACEHOLDER;
  function applyProfile() {
    PROFILE = profileFor(PROJECT);
    PRIVATE = !!(PROFILE && PROFILE.private);
    TOPICS = (PROFILE && PROFILE.topics) || null;
    TYPES = PROFILE && PROFILE.types ? PROFILE.types.map(function (t) { return [t[0], t[1], t[2]]; }) : BASE_TYPES;
    PLACEHOLDER = BASE_PLACEHOLDER;
    if (PROFILE && PROFILE.types) {
      PLACEHOLDER = {};
      PROFILE.types.forEach(function (t) { PLACEHOLDER[t[0]] = t[3] || BASE_PLACEHOLDER[t[0]]; });
    }
  }
  applyProfile();
  function routeInfo() { return PROFILE && PROFILE.route ? PROFILE.route(location.pathname) || {} : {}; }
  // What leaves the page about where the person is. Private tools: the route only.
  function pagePath() { return PRIVATE ? location.pathname : location.pathname + location.search; }
  function pageUrl() { return PRIVATE ? location.origin + location.pathname : location.href; }
  function pageTitle() { return PRIVATE ? (routeInfo().screen || projectName(PROJECT)) : document.title; }

  var MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('yfb:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('yfb:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  // Cross-origin: the sign-in cookie goes with every request (credentials: 'include'). Changes also carry
  // X-Yondr-Feedback: 1, which the API requires (CSRF protection).
  // Reads (GET) are retried twice on a network error or a 5xx, so a brief hiccup doesn't show an error; changes are
  // sent once (a retry could save the same feedback twice).
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var headers = {};
    if (opts.body) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['x-yondr-feedback'] = '1';
    var tries = method === 'GET' ? 3 : 1;
    function attempt(i) {
      return fetch(API + path, {
        method: method,
        credentials: 'include',
        mode: 'cors',
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      }).then(function (r) {
        if (r.status >= 500 && i < tries) return later(i);
        return r;
      }, function (e) {
        if (i < tries) return later(i);
        throw new Error('Can\'t reach the feedback tool. Check your connection and try again.');
      });
    }
    function later(i) { return new Promise(function (res) { setTimeout(res, 400 * i); }).then(function () { return attempt(i + 1); }); }
    return attempt(1).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) throw new Error('Your Yondr sign-in has expired. Reload the page to sign in again.');
        if (!r.ok) throw new Error(d.error || ('Request failed (' + r.status + ')'));
        return d;
      });
    });
  }

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    });
    (kids || []).forEach(function (k) { if (k != null) e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k); });
    return e;
  }

  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 604800) return Math.floor(s / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  var ICON = {
    chat: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" stroke-width="2.6"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    min: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 12h12"/></svg>',
    camera: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    target: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    upload: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    pen: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l4-1 11-11-3-3L5 16z"/></svg>',
    box: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="6" width="16" height="12" rx="1.5"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L19 5M10 5h9v9"/></svg>',
    mark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 15h16v4H4z" fill="currentColor" opacity=".35"/><path d="M7 11l4-6 6 6"/></svg>',
    text: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 6h14M12 6v13"/></svg>',
    blur: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="4" y="4" width="4" height="4" opacity=".9"/><rect x="10" y="4" width="4" height="4" opacity=".4"/><rect x="16" y="4" width="4" height="4" opacity=".8"/><rect x="4" y="10" width="4" height="4" opacity=".4"/><rect x="10" y="10" width="4" height="4" opacity=".9"/><rect x="16" y="10" width="4" height="4" opacity=".3"/><rect x="4" y="16" width="4" height="4" opacity=".7"/><rect x="10" y="16" width="4" height="4" opacity=".3"/><rect x="16" y="16" width="4" height="4" opacity=".9"/></svg>',
    crop: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 2v16h16M2 6h16v16"/></svg>',
    undo: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l4-1 11-11-3-3L5 16z"/></svg>',
    help: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6M12 17h.01" stroke-width="2.2"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
    ext: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
  };

  // Brand fonts must be declared in the document (not the shadow root) to load everywhere.
  // Type: the brand fonts Exposure (headings) and Milling (text) come first, by the family names of
  // overyondr-website-v1 scripts/shared/yondr-type.css. They are licensed and served only same-origin behind each tool's
  // sign-in, so the widget never loads them itself: an embedding page that loads /yondr-type.css declares them in the
  // document, which reaches this Shadow DOM too. Elsewhere the open-licence Fraunces + Inter Tight below are used.
  var fontCss = document.createElement('style');
  // Fallback type (Yondr Brand Guidelines v1.0, open licence): Fraunces (headlines) + Inter Tight, from this origin.
  fontCss.textContent = [['YFB Fraunces', 'fraunces-latin', [400, 500]], ['YFB Inter Tight', 'inter-tight-latin', [400, 600, 700]]]
    .map(function (f) {
      return f[2].map(function (w) {
        return "@font-face{font-family:'" + f[0] + "';src:url(" + BASE + "/brand/fonts/" + f[1] + '-' + w + "-normal.woff2) format('woff2');font-weight:" + w + ';font-display:swap}';
      }).join('');
    }).join('');
  document.head.appendChild(fontCss);

  var STYLES = '\
:host{all:initial}\
*{box-sizing:border-box}\
.root{--g:#1c300b;--deep:#2a4216;--l:#daff6b;--ow:#f4f9d1;--ob:#1e1e1e;--paper:#fafbf7;--mist:#e7ecdf;--stone:#d3d6c8;--sage:#9dae7e;--moss:#4f6b35;\
 --line:var(--stone);--muted:var(--moss);--r:16px;\
 --sans:"Yondr Milling","YFB Inter Tight","Inter Tight",Arial,sans-serif;--serif:"Yondr Exposure","YFB Fraunces",Fraunces,Georgia,serif;\
 font:400 14px/1.5 var(--sans);color:var(--ob);-webkit-font-smoothing:antialiased}\
button{font:inherit;color:inherit;cursor:pointer}\
:focus-visible{outline:3px solid var(--g);outline-offset:2px}\
.launcher:focus-visible,.head :focus-visible,.annot :focus-visible,.shot .acts button:focus-visible{outline-color:var(--l)}\
.launcher{position:fixed;right:0;top:50%;z-index:2147483000;display:flex;flex-direction:column;align-items:center;gap:10px;\
 padding:16px 11px 18px;border:0;border-radius:14px 0 0 14px;background:var(--g);color:var(--l);\
 box-shadow:0 0 0 2px var(--ow),0 0 0 3.5px rgba(18,33,10,.35),-10px 14px 34px -8px rgba(0,0,0,.5);transform:translate(4px,-50%);\
 transition:transform .25s cubic-bezier(.2,.7,.2,1),padding .25s}\
.launcher:hover,.launcher:focus-visible{transform:translate(0,-50%);padding-right:13px}\
.launcher svg{width:18px;height:18px}\
.launcher .lbl{writing-mode:vertical-rl;transform:rotate(180deg);font-weight:700;font-size:13px;letter-spacing:.14em;text-transform:uppercase;white-space:nowrap}\
.launcher .dot{position:absolute;top:7px;left:7px;width:9px;height:9px;border-radius:50%;background:var(--l);box-shadow:0 0 0 2px var(--g)}\
.panel{position:fixed;top:0;right:0;bottom:0;z-index:2147483001;width:420px;max-width:100vw;\
 display:flex;flex-direction:column;background:var(--paper);border-radius:var(--r) 0 0 var(--r);overflow:hidden;\
 box-shadow:0 0 0 1.5px var(--ow),0 0 0 3px var(--g),-40px 0 90px -20px rgba(0,0,0,.6);animation:slide .32s cubic-bezier(.2,.7,.2,1)}\
.scrim{position:fixed;inset:0;z-index:2147483000;pointer-events:none;animation:fade .32s;\
 background:linear-gradient(90deg,rgba(18,33,10,.10),rgba(18,33,10,.28) 55%,rgba(18,33,10,.5))}\
.panel.hidden+.scrim{display:none}\
@keyframes slide{from{transform:translateX(40px);opacity:0}}\
@keyframes fade{from{opacity:0}}\
@keyframes pop{from{opacity:0;transform:translateY(12px) scale(.97)}}\
.head{background:var(--g);color:var(--ow);padding:16px 16px 0}\
.head .top{display:flex;align-items:center;justify-content:space-between;gap:8px}\
.brand{display:flex;align-items:center;gap:10px}\
.brand img{width:80px;height:auto;display:block}\
.brand span{font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--sage);padding-left:10px;border-left:1px solid rgba(157,174,126,.45)}\
.icon-btn{display:grid;place-items:center;width:32px;height:32px;border:0;border-radius:10px;background:transparent;color:var(--ow)}\
.icon-btn:hover{background:rgba(244,249,209,.1)}\
.tabs{display:flex;gap:4px;margin-top:14px}\
.tab{position:relative;border:0;background:transparent;color:var(--sage);padding:10px 12px 12px;font-weight:600;font-size:13.5px}\
.tab[aria-selected=true]{color:var(--l)}\
.tab[aria-selected=true]::after{content:"";position:absolute;left:12px;right:12px;bottom:0;height:3px;border-radius:3px 3px 0 0;background:var(--l)}\
.tab .count{margin-left:6px;font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;background:var(--deep);color:var(--ow)}\
.tab .new{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--l);margin-left:6px;vertical-align:2px}\
.body{flex:1;overflow:auto;padding:18px;overscroll-behavior:contain}\
.foot{padding:12px 18px 16px;border-top:1px solid var(--line);background:var(--paper)}\
.foot:empty{display:none}\
h3{font:400 22px/1.15 var(--serif);color:var(--g);margin:0 0 4px}\
.sub{margin:0 0 16px;color:var(--muted);font-size:13px}\
.label{display:block;font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--moss);margin:16px 0 8px}\
.chips{display:flex;flex-wrap:wrap;gap:6px}\
.chip{border:1px solid var(--line);background:var(--ow);border-radius:999px;padding:6px 12px;font-size:13px;color:var(--g);transition:all .15s}\
.chip:hover{border-color:var(--moss)}\
.chip[aria-pressed=true]{background:var(--g);border-color:var(--g);color:var(--ow);font-weight:700}\
textarea{display:block;width:100%;min-height:110px;max-height:260px;resize:vertical;border:1.5px solid var(--line);border-radius:10px;background:#fff;\
 padding:12px 14px;font:inherit;font-size:14.5px;color:var(--ob);line-height:1.5;transition:border-color .15s,box-shadow .15s}\
textarea:focus{outline:0;border-color:var(--g);box-shadow:0 0 0 3px rgba(218,255,107,.7)}\
.select{display:block;width:100%;min-height:40px;border:1.5px solid var(--line);border-radius:10px;background:#fff;padding:8px 12px;font:inherit;\
 font-size:14.5px;color:var(--ob);cursor:pointer}\
.select:focus{outline:0;border-color:var(--g);box-shadow:0 0 0 3px rgba(218,255,107,.7)}\
.tools{display:flex;gap:6px;margin-top:10px}\
.tool{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--line);background:var(--ow);border-radius:12px;\
 padding:9px 6px;font-size:12.5px;font-weight:600;color:var(--g);transition:all .15s}\
.tool:hover{border-color:var(--moss);background:var(--mist)}\
.shots{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}\
.shot{position:relative;width:88px;height:62px;border-radius:10px;overflow:hidden;border:1px solid var(--line);background:#eee}\
.shot img{width:100%;height:100%;object-fit:cover;display:block}\
.shot .acts{position:absolute;inset:auto 4px 4px auto;display:flex;gap:3px}\
.shot .acts button{width:24px;height:24px;border:0;border-radius:7px;background:rgba(28,48,11,.85);color:var(--l);display:grid;place-items:center}\
.privacy{margin:8px 0 0;padding:8px 10px;border-radius:10px;background:var(--mist);color:var(--g);font-size:12.5px;line-height:1.45;overflow-wrap:anywhere}\
.pin{display:flex;align-items:center;gap:8px;margin-top:10px;padding:8px 10px;border-radius:12px;background:var(--mist);color:var(--g);font-size:12.5px}\
.pin code{font:inherit;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}\
.pin button{border:0;background:transparent;color:var(--g);padding:2px}\
.seg{display:flex;padding:3px;border-radius:12px;background:var(--mist);gap:2px}\
.seg button{flex:1;border:0;background:transparent;border-radius:9px;padding:7px 4px;font-size:12.5px;font-weight:600;color:var(--moss)}\
.seg button[aria-pressed=true]{background:var(--paper);color:var(--g);box-shadow:0 1px 3px rgba(28,48,11,.18)}\
.seg button[data-v=critical][aria-pressed=true]{background:#c83a2a;color:#fff}\
.ctx{margin-top:14px;font-size:12px;color:var(--muted);display:flex;gap:6px;align-items:center;flex-wrap:wrap}\
.ctx b{font-weight:600;color:var(--g)}\
.primary{display:flex;width:100%;min-height:48px;align-items:center;justify-content:center;gap:8px;border:0;border-radius:999px;padding:0 18px;\
 background:var(--g);color:var(--ow);font-weight:700;font-size:15px;transition:transform .15s,opacity .15s}\
.primary:hover{background:var(--deep)}\
.primary[disabled]{opacity:.4;cursor:not-allowed;background:var(--g)}\
.hint{display:flex;justify-content:space-between;margin-top:8px;font-size:11.5px;color:var(--muted)}\
kbd{font:600 11px/1 var(--sans);padding:2px 5px;border-radius:5px;border:1px solid var(--line);background:var(--ow);color:var(--g)}\
.error{margin-top:10px;padding:9px 12px;border-radius:10px;background:#fde8e4;color:#8a2416;font-size:13px}\
.done{padding:40px 8px}\
.done .badge{width:64px;height:64px;margin:0 0 18px;border-radius:50%;display:grid;place-items:center;background:var(--g);color:var(--l);animation:pop .35s cubic-bezier(.2,.7,.2,1)}\
.row-btns{display:flex;gap:8px;margin-top:18px}\
.ghost{display:inline-flex;align-items:center;justify-content:center;min-height:40px;border:1.5px solid var(--line);background:#fff;border-radius:999px;padding:0 16px;font-weight:700;color:var(--g)}\
.ghost:hover{border-color:var(--g);background:var(--mist)}\
.filter{display:flex;gap:6px;margin:0 0 12px}\
.item{display:block;width:100%;text-align:left;border:1px solid var(--line);background:var(--ow);border-radius:var(--r);padding:14px 16px;margin-bottom:10px;transition:border-color .15s,transform .15s}\
.item:hover{border-color:var(--moss);transform:translateY(-1px)}\
.item .meta{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);margin-bottom:6px;flex-wrap:wrap}\
.item p{margin:0;color:var(--ob);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\
.item .unread{width:8px;height:8px;border-radius:50%;background:var(--g);margin-left:auto}\
.pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.02em}\
.pill.t{background:var(--mist);color:var(--g)}\
.s-new{background:var(--mist);color:var(--g)}.s-reviewing{background:#fff2c2;color:#6b5100}.s-agreed{background:#dff5c9;color:#245a10}\
.s-planned{background:#dce8ff;color:#1d3f8a}.s-done{background:var(--g);color:var(--ow)}.s-wont_do{background:#eee;color:#666}\
.s-later{background:#efe9dc;color:#5b4a1f}.s-implementing{background:#e3f0d6;color:#245a10}.s-rejected{background:#eee;color:#666}.s-already_fixed{background:#dff5c9;color:#245a10}\
.empty{color:var(--muted);padding:28px 4px}\
.pg{border:1px solid var(--line);background:var(--ow);border-radius:var(--r);padding:12px 14px;margin-bottom:10px}\
.pg .meta{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);margin-bottom:6px;flex-wrap:wrap}\
.pg p{margin:0 0 8px;color:var(--ob);overflow-wrap:anywhere}\
.pg .acts{display:flex;align-items:center;gap:10px;flex-wrap:wrap}\
.plus{display:inline-flex;align-items:center;gap:6px;min-height:36px;border:1.5px solid var(--line);background:#fff;border-radius:999px;padding:0 14px;font-weight:700;color:var(--g)}\
.plus[aria-pressed=true]{background:var(--g);border-color:var(--g);color:var(--ow)}\
.prefs{display:flex;align-items:flex-start;gap:8px;margin:14px 2px 0;font-size:12.5px;color:var(--muted)}\
.prefs input{margin-top:2px;width:16px;height:16px;accent-color:var(--g)}\
.emails{margin:18px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:var(--r);background:var(--ow)}\
.emails h3{margin:0 0 4px;font-size:14px}\
.emails .why{margin:0 0 8px;font-size:12px;color:var(--muted)}\
.emails .prefs{margin:10px 0 0}\
.emails .prefs label b{display:block;color:var(--ob);font-weight:700}\
.emails .prefs input:disabled{opacity:.6}\
.emails .sum{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:10px 0 0;font-size:12.5px;color:var(--muted)}\
.emails .sum label{flex:1 1 180px}\
.emails .sum label b{display:block;color:var(--ob);font-weight:700}\
.emails .sum select{min-height:36px;width:auto;max-width:100%}\
.empty h3{margin-bottom:8px}\
.back{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--g);font-weight:600;padding:0;margin-bottom:12px}\
.detail .msg{white-space:pre-wrap;overflow-wrap:anywhere;margin:10px 0 12px;font-size:14.5px}\
.gallery{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px}\
.gallery a{display:block;border-radius:10px;overflow:hidden;border:1px solid var(--line)}\
.gallery img{width:100%;display:block}\
.thread{margin-top:14px;border-top:2px solid var(--line);padding-top:12px}\
.cmt{margin-bottom:12px}\
.cmt .who{font-size:12px;font-weight:700;color:var(--g)}\
.cmt .who span{font-weight:400;color:var(--muted);margin-left:6px}\
.cmt .team{display:inline-block;margin-left:6px;padding:0 6px;border-radius:999px;background:var(--g);color:var(--ow);font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}\
.cmt p{margin:3px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}\
.reply{display:flex;gap:8px;margin-top:10px}\
.reply textarea{min-height:44px;height:44px;border-radius:12px;padding:10px 12px;font-size:14px}\
.reply button{flex:none;width:44px;border:0;border-radius:12px;background:var(--g);color:var(--ow);display:grid;place-items:center}\
.linkish{display:inline-flex;align-items:center;gap:4px;color:var(--g);font-weight:600;font-size:12.5px;text-decoration:none}\
.danger{color:#a3311f}\
.spinner{width:22px;height:22px;border-radius:50%;border:2.5px solid rgba(28,48,11,.15);border-top-color:var(--g);animation:spin .8s linear infinite;margin:40px auto}\
@keyframes spin{to{transform:rotate(360deg)}}\
.spot-hl{position:fixed;z-index:2147482998;pointer-events:none;border:3px solid var(--l);border-radius:6px;box-shadow:0 0 0 2px var(--g),0 0 0 9999px rgba(28,48,11,.18)}\
.spot-hl.anim{animation:yfbspot 3.2s ease forwards}\
@keyframes yfbspot{0%,70%{opacity:1}100%{opacity:0}}\
.pick-hl{position:fixed;z-index:2147482999;pointer-events:none;border:2px solid var(--g);background:rgba(28,48,11,.10);border-radius:4px;box-shadow:0 0 0 2px var(--ow),0 0 0 9999px rgba(28,48,11,.28);transition:all .06s}\
.pick-tip{position:fixed;z-index:2147483002;left:50%;top:16px;transform:translateX(-50%);background:var(--g);color:var(--ow);border-radius:999px;padding:10px 16px;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.35)}\
.pick-tip b{color:var(--l)}\
.annot{position:fixed;inset:0;z-index:2147483003;background:rgba(28,48,11,.96);display:flex;flex-direction:column;animation:fade .2s}\
@keyframes fade{from{opacity:0}}\
.annot-bar{display:flex;align-items:center;gap:6px;padding:12px 16px;color:var(--ow);flex-wrap:wrap}\
.annot-bar .title{font:400 20px/1 var(--serif);color:var(--ow);margin-right:auto}\
.annot-bar .tb{display:grid;place-items:center;width:38px;height:38px;border-radius:11px;border:0;background:rgba(244,249,209,.08);color:var(--ow)}\
.annot-bar .tb:hover{background:rgba(244,249,209,.16)}\
.annot-bar .tb[aria-pressed=true]{background:var(--deep);color:var(--l);box-shadow:inset 0 0 0 1.5px var(--l)}\
.annot-bar .sep{width:1px;height:26px;background:rgba(244,249,209,.18);margin:0 6px}\
.annot-bar .sw{width:22px;height:22px;border-radius:50%;border:2px solid transparent;padding:0;box-shadow:inset 0 0 0 1px rgba(244,249,209,.45)}\
.annot-bar .sw[aria-pressed=true]{border-color:var(--ow);box-shadow:0 0 0 2px var(--g) inset}\
.annot-bar .act{border:0;border-radius:12px;padding:10px 16px;font-weight:700;white-space:nowrap}\
.annot-bar .end{display:flex;gap:6px;margin-left:auto}\
.annot-bar .act.cancel:hover{background:rgba(244,249,209,.08)}\
.annot-bar .act.ok:hover{background:#fff}\
.annot-bar :focus-visible{outline-color:var(--l)}\
.annot-bar .act.cancel{background:transparent;color:var(--ow)}\
.annot-bar .act.ok{background:var(--ow);color:var(--g)}\
.annot-stage{flex:1;display:grid;place-items:center;overflow:hidden;padding:0 16px 16px}\
.annot-stage canvas{max-width:100%;max-height:100%;border-radius:8px;box-shadow:0 20px 60px rgba(0,0,0,.5);cursor:crosshair;touch-action:none;background:#fff}\
.annot-text{position:fixed;z-index:2147483004;font:600 18px var(--sans);color:#c83a2a;background:rgba(255,255,255,.9);border:2px solid var(--g);border-radius:6px;padding:4px 6px;min-width:120px}\
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483005;background:var(--g);color:var(--ow);padding:10px 16px;border-radius:12px;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.35);animation:pop .25s}\
.bar{position:fixed;top:0;left:0;right:0;height:44px;z-index:2147483002;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;\
 padding:0 10px 0 16px;background:var(--g);color:var(--ow);font:500 13.5px/1 var(--sans);box-shadow:0 1px 0 rgba(0,0,0,.28)}\
.bar a,.bar button{font:inherit;color:inherit;text-decoration:none;border:0;background:transparent;cursor:pointer}\
.bar :focus-visible{outline-color:var(--l)}\
.bar .left{display:flex;align-items:center;gap:12px;min-width:0}\
.bar .wm{display:flex;align-items:center;gap:10px;color:var(--sage);font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;white-space:nowrap}\
.bar .wm img{width:80px;height:auto;display:block}\
.bar .wm span{padding-left:10px;border-left:1px solid rgba(157,174,126,.45)}\
.b-back{display:inline-flex;align-items:center;gap:6px;padding:7px 12px 7px 8px;border-radius:999px;font-weight:600;white-space:nowrap}\
.b-back:hover{background:var(--deep)}\
.b-switch{display:flex;padding:3px;border-radius:999px;background:var(--deep)}\
.b-switch a{padding:6px 16px;border-radius:999px;font-weight:700;color:var(--sage)}\
.b-switch a:hover{color:var(--ow)}\
.b-switch a[aria-current=page]{background:var(--ow);color:var(--g)}\
.bar .right{display:flex;justify-content:flex-end;align-items:center;gap:4px}\
.b-tour{display:inline-flex;align-items:center;gap:6px;padding:7px 10px;border-radius:999px;font-weight:600;color:var(--sage)!important}\
.b-tour:hover{color:var(--ow)!important;background:var(--deep)!important}\
.b-fb{position:relative;display:inline-flex;align-items:center;gap:8px;border-radius:999px;padding:7px 16px 7px 12px;background:var(--ow)!important;color:var(--g)!important;font-weight:700!important;white-space:nowrap}\
.b-fb:hover{background:#fff!important}\
.b-fb svg{width:18px;height:18px}\
.b-fb .dot{position:absolute;top:1px;right:3px;width:10px;height:10px;border-radius:50%;background:var(--g);box-shadow:0 0 0 2px var(--ow)}\
.b-fb .s,.b-back .s{display:none}\
.with-bar .panel{top:44px;border-radius:var(--r) 0 0 0}\
.with-bar .pick-tip{top:60px}\
.tour{position:fixed;inset:0;z-index:2147483006}\
.tour .veil{position:fixed;inset:0;background:rgba(28,48,11,.66);animation:fade .3s}\
.tour .spot{position:fixed;border-radius:14px;pointer-events:none;box-shadow:0 0 0 2px var(--l),0 0 0 9999px rgba(28,48,11,.66);transition:all .45s cubic-bezier(.2,.7,.2,1)}\
.tcard{position:fixed;width:min(360px,calc(100vw - 24px));background:var(--paper);color:var(--ob);border-radius:var(--r);padding:24px;\
 box-shadow:0 24px 60px -12px rgba(0,0,0,.55);animation:fade .45s;transition:left .45s cubic-bezier(.2,.7,.2,1),top .45s cubic-bezier(.2,.7,.2,1)}\
.tcard.wide{width:min(460px,calc(100vw - 24px))}\
.tcard .wmk{width:80px;display:block;margin-bottom:18px}\
.tcard .eyebrow{font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--moss);margin:0 0 8px}\
.tcard h2{font:400 24px/1.15 var(--serif);color:var(--g);margin:0 0 8px;text-wrap:balance}\
.tcard p{margin:0;font-size:14.5px;line-height:1.5}\
.tcard ol{list-style:none;margin:14px 0 0;padding:0}\
.tcard li{display:grid;grid-template-columns:30px 1fr;gap:4px 10px;padding:12px 0;border-top:2px solid var(--mist)}\
.tcard li b{grid-row:span 2;font:400 26px/1 var(--serif);color:var(--g)}\
.tcard li strong{font-weight:700;color:var(--g)}\
.tcard li span{font-size:14px;color:var(--ob)}\
.tnav{display:flex;align-items:center;gap:8px;margin-top:20px}\
.tdots{display:flex;gap:5px;margin-right:auto}\
.tdots i{width:6px;height:6px;border-radius:3px;background:var(--stone);transition:width .3s}\
.tdots i.on{width:18px;background:var(--g)}\
.tskip{border:0;background:transparent;color:var(--moss);font-weight:600;padding:8px 6px;font-size:13px}\
.tskip:hover{color:var(--g)}\
.tnav .primary{width:auto;min-height:40px;padding:0 18px;font-size:14px}\
.tnav .ghost{padding:0 14px}\
.tnav button{white-space:nowrap}\
@media (max-width:1000px){.bar .wm span{display:none}}\
@media (max-width:720px){.bar{grid-template-columns:auto 1fr auto;gap:6px;padding:0 6px}.bar .wm,.b-tour .l,.b-fb .l,.b-back .l{display:none}.b-fb .s,.b-back .s{display:inline}\
.b-switch{justify-self:center}.b-switch a{padding:6px 12px}.b-fb{padding:7px 12px 7px 10px}}\
.hidden{display:none!important}\
.pos-left .launcher{right:auto;left:0;border-radius:0 14px 14px 0;transform:translate(-4px,-50%)}\
.pos-left .launcher:hover,.pos-left .launcher:focus-visible{transform:translate(0,-50%);padding-right:11px;padding-left:13px}\
.pos-left .launcher .dot{left:auto;right:7px}\
.pos-left .panel{right:auto;left:0;border-radius:0 var(--r) var(--r) 0}\
.pos-left.with-bar .panel{border-radius:0 0 var(--r) 0}\
.pos-left .scrim{background:linear-gradient(270deg,rgba(18,33,10,.10),rgba(18,33,10,.28) 55%,rgba(18,33,10,.5))}\
.pos-none .launcher{display:none!important}\
.about{display:flex;align-items:center;gap:8px;margin:0 0 4px;padding:8px 10px;border-radius:12px;background:var(--mist);color:var(--g);font-size:12.5px}\
.about b{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}\
.about button{border:0;background:transparent;color:var(--g);padding:2px;display:grid;place-items:center}\
@media (max-width:480px){.panel,.with-bar .panel{width:100vw;border-radius:0;box-shadow:none}.launcher{padding:12px 7px 13px}\
.tnav.stack{flex-wrap:wrap}.tnav.stack .tdots{flex-basis:100%;margin-bottom:6px}.tnav.stack button{flex:1}\
.annot-bar .title{flex-basis:100%;margin-bottom:4px}.annot-bar .sep{display:none}}\
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}';

  // ------------------------------------------------------------------ mount
  var hostEl = document.createElement('div');
  hostEl.id = 'yondr-feedback';
  hostEl.setAttribute('data-html2canvas-ignore', '');
  document.body.appendChild(hostEl);
  var shadow = hostEl.attachShadow({ mode: 'open' });
  shadow.appendChild(el('style', { text: STYLES }));
  var root = el('div', { class: 'root pos-' + CFG.position });
  shadow.appendChild(root);

  var state = {
    open: false, tab: 'new', type: store.get('draft:type', 'idea'), priority: 'normal',
    asset: defaultAsset, message: '', shots: [], pin: null, section: null, sending: false,
    me: null, items: null, detail: null, filter: 'page', hidden: false, error: '',
    seen: store.get('seen', {}), lastId: null, about: store.get('draft:about', 'portal'),
    topic: null, topicPicked: false,
  };
  // A remembered type this project doesn't offer falls back to Idea.
  if (!TYPES.some(function (t) { return t[0] === state.type; })) state.type = 'idea';
  // The topic follows the screen until the person picks one.
  function autoTopic() { if (TOPICS && !state.topicPicked) state.topic = routeInfo().topic || null; }
  // Drafts are kept per page, and per asset when feedback is about one (same key as before for plain pages).
  function draftKey() { return 'draft:' + location.pathname + (state.asset ? '::asset:' + PROJECT + ':' + state.asset.id : ''); }
  state.message = store.get(draftKey(), '');

  var launcher = el('button', { class: 'launcher', 'aria-label': 'Give feedback', 'aria-expanded': 'false', html: ICON.chat },
    [el('span', { class: 'lbl', text: 'Give feedback' })]);
  launcher.addEventListener('click', function () { toggle(true); });
  root.appendChild(launcher);
  var panel = el('section', { class: 'panel hidden', role: 'dialog', 'aria-label': 'Yondr feedback' });
  root.appendChild(panel);
  // Dims the page behind the open panel; display follows the panel via `.panel.hidden + .scrim`.
  root.appendChild(el('div', { class: 'scrim', 'aria-hidden': 'true' }));

  function toast(msg) {
    var t = el('div', { class: 'toast', role: 'status', text: msg });
    root.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  }

  var opener = null, oneOffAsset = false;
  function setAssetState(a) {
    if (state.message.trim()) store.set(draftKey(), state.message);
    state.asset = a;
    state.message = store.get(draftKey(), '');
    state.lastId = null;
  }
  function toggle(open) {
    // What the person was looking at, before the panel covers it.
    if (open && !state.open) { state.section = captureSection('open'); autoTopic(); }
    state.open = open;
    panel.classList.toggle('hidden', !open);
    launcher.classList.toggle('hidden', open || state.hidden);
    launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { opener = (shadow.activeElement || document.activeElement); render(); refreshMine(); }
    else {
      // An asset passed to open() applies while the panel is open; afterwards the page default is back.
      if (oneOffAsset) { oneOffAsset = false; setAssetState(defaultAsset); }
      var back = opener && opener.isConnected && !(opener.classList && opener.classList.contains('hidden')) ? opener : barFb || launcher;
      opener = null;
      if (back && back.focus) back.focus();
    }
  }
  store.set('hidden', false); // undo the old "Hide widget" choice saved in this browser: the tab is always available now

  document.addEventListener('keydown', function (e) {
    if (e.altKey && e.shiftKey && (e.key === 'F' || e.key === 'f' || e.code === 'KeyF')) {
      e.preventDefault();
      toggle(!state.open); // keyboard shortcut: open or close the feedback panel
    }
  });
  panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });

  // ------------------------------------------------------------------ data
  function unreadCount() {
    if (!state.items) return 0;
    return state.items.filter(function (i) { return isUnread(i); }).length;
  }
  function isUnread(i) {
    var s = state.seen[i.id];
    return s != null && (i.comment_count > s.c || i.status !== s.s);
  }
  function markSeen(i) {
    state.seen[i.id] = { c: i.comment_count, s: i.status };
    store.set('seen', state.seen);
  }
  function refreshMine() {
    return api('feedback?scope=mine&sort=updated').then(function (d) {
      state.items = d.items;
      d.items.forEach(function (i) { if (!state.seen[i.id]) markSeen(i); });
      updateDot();
      if (state.open && state.tab === 'mine' && !state.detail) render();
      else if (state.open) renderHead();
    }).catch(function () { /* offline or signed out */ });
  }
  function updateDot() {
    var d = launcher.querySelector('.dot');
    var n = unreadCount();
    if (n && !d) launcher.appendChild(el('span', { class: 'dot', 'aria-label': n + ' updates' }));
    if (!n && d) d.remove();
    if (barFb) {
      var bd = barFb.querySelector('.dot');
      if (n && !bd) barFb.appendChild(el('span', { class: 'dot', 'aria-label': n + ' updates' }));
      if (!n && bd) bd.remove();
    }
  }
  api('me').then(function (m) { state.me = m; if (state.open) render(); }).catch(function () {});
  refreshMine();
  setInterval(function () { if (!document.hidden) refreshMine(); }, 60000);

  // ------------------------------------------------------------------ toolbar (V1, V2 and V3 only)
  // A slim bar across the top: back to the version page, a V1/V2/V3 switch and a Give feedback button.
  // The page is pushed down by BAR_H; fixed/sticky elements pinned to the top are moved below the bar.
  var BAR_H = 44;
  var bar = null, barFb = null, offsetStyle = null, shifted = [], offsetOn = false;
  function siteUrl(sub) { return location.protocol + '//' + (sub ? sub + '.' : '') + location.host.replace(/^(v[1-3]|www)\./, '') + '/'; }
  function setOffset(on) {
    if (!bar) return;
    offsetOn = on;
    if (!offsetStyle) { offsetStyle = document.createElement('style'); offsetStyle.id = 'yfb-offset'; document.head.appendChild(offsetStyle); }
    offsetStyle.textContent = on ? 'html{margin-top:' + BAR_H + 'px!important;scroll-padding-top:' + BAR_H + 'px}' : '';
    shiftFixed();
  }
  function shiftFixed() {
    if (observer) observer.disconnect();
    shifted.forEach(function (n) { n.style.setProperty('top', n.__yfb[0], n.__yfb[1]); delete n.__yfb; });
    shifted = [];
    if (offsetOn) {
      var all = document.body.getElementsByTagName('*');
      var bodyStatic = getComputedStyle(document.body).position === 'static';
      for (var i = 0; i < all.length; i++) {
        var n = all[i];
        if (n === hostEl) continue;
        var cs = getComputedStyle(n);
        // Fixed/sticky elements pinned near the top, and absolute ones placed against the page itself
        // (e.g. the V1 Squarespace header), would otherwise sit under the bar.
        var pageAbs = cs.position === 'absolute' && n.offsetParent === document.body && bodyStatic;
        if ((cs.position !== 'fixed' && cs.position !== 'sticky' && !pageAbs) || cs.top === 'auto') continue;
        var t = parseFloat(cs.top);
        if (!(t < BAR_H)) continue;
        n.__yfb = [n.style.getPropertyValue('top'), n.style.getPropertyPriority('top')];
        n.style.setProperty('top', (t + BAR_H) + 'px', 'important');
        shifted.push(n);
      }
    }
    if (observer) observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }
  var observer = null, shiftTimer = null;
  function queueShift() { clearTimeout(shiftTimer); shiftTimer = setTimeout(shiftFixed, 300); }
  if (WEBSITE && SITE !== 'portal') {
    barFb = el('button', { class: 'b-fb', type: 'button', 'aria-label': 'Give feedback on this page', html: ICON.chat, onclick: function () { toggle(true); } },
      [el('span', { class: 'l', text: 'Give feedback' }), el('span', { class: 's', text: 'Feedback' })]);
    bar = el('nav', { class: 'bar', 'aria-label': 'Yondr website preview' }, [
      el('div', { class: 'left' }, [
        el('div', { class: 'wm' }, [el('img', { src: BASE + '/brand/yondr-lichen.svg', alt: 'Yondr' }), el('span', { text: 'Website preview' })]),
        el('a', { class: 'b-back', href: siteUrl(''), html: ICON.chevron }, [el('span', { class: 'l', text: 'All versions' }), el('span', { class: 's', text: 'Versions' })]),
      ]),
      el('div', { class: 'b-switch', role: 'group', 'aria-label': 'Switch version' }, VERSIONS.map(function (v) {
        return el('a', { href: v === SITE ? location.pathname : siteUrl(v), 'aria-current': v === SITE ? 'page' : false,
          title: v === SITE ? 'You’re on ' + v.toUpperCase() : 'Open ' + v.toUpperCase() + ' (home page)', text: v.toUpperCase() });
      })),
      el('div', { class: 'right' }, [
        el('button', { class: 'b-tour', type: 'button', 'aria-label': 'Take the tour', html: ICON.help, onclick: function () { if (!tourEl) startTour(0, false); } },
          [el('span', { class: 'l', text: 'Tour' })]),
        barFb,
      ]),
    ]);
    root.classList.add('with-bar');
    root.insertBefore(bar, root.firstChild);
    observer = new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) if (!hostEl.contains(list[i].target) && list[i].target !== hostEl) return queueShift();
    });
    setOffset(true);
    window.addEventListener('resize', queueShift);
    window.addEventListener('load', queueShift);
  }

  // ------------------------------------------------------------------ tour (first visits)
  // Offered on a person's first three visits (a visit = back after 30+ minutes away), at most once per visit.
  //  - Finishing it ends it for good.
  //  - "Skip for now" the first time: we point at the Tour button and offer to resume next visit.
  //  - Skipping a second time: one last pointer to the Tour button, then never shown automatically again.
  //  - Someone who stopped part-way (and hasn't skipped twice) is still offered the rest after visit three.
  // State lives in one cookie on .overyondrdev.com, so it's shared by the version page, V1 and V2.
  var SHARED = /(^|\.)overyondrdev\.com$/.test(location.hostname);
  // The tour belongs to the website preview (data-toolbar="website"); other tools get just the feedback button.
  var TOUR_KEYS = ['v', 's', 'st', 'd', 't', 'sh'];   // visits, skips, step reached, done, last seen (s), shown this visit
  var TOUR_MAX_VISITS = 3, TOUR_SKIPS = 2, VISIT_GAP = 30 * 60;
  function readTour() {
    var raw = SHARED ? (document.cookie.match(/(?:^|;\s*)yfb_tour=([^;]*)/) || [])[1] : store.get('tourState', null);
    var t = { v: 0, s: 0, st: 0, d: 0, t: 0, sh: 0 };
    if (raw === 'done') { t.d = 1; return t; }   // finished before this version
    if (raw) decodeURIComponent(raw).split('.').forEach(function (p) {
      var m = p.match(/^([a-z]+)(\d+)$/);
      if (m && TOUR_KEYS.indexOf(m[1]) > -1) t[m[1]] = +m[2];
    });
    return t;
  }
  function saveTour() {
    var val = TOUR_KEYS.map(function (k) { return k + tour[k]; }).join('.');
    if (SHARED) document.cookie = 'yfb_tour=' + val + '; domain=.overyondrdev.com; path=/; max-age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    else store.set('tourState', val);
  }
  var tour = readTour();
  if (WEBSITE) (function countVisit() {
    var now = Math.floor(Date.now() / 1000);
    if (!tour.t || now - tour.t > VISIT_GAP) { tour.v++; tour.sh = 0; }
    tour.t = now;
    saveTour();
  })();
  function tourButton() { return bar ? bar.querySelector('.b-tour') : document.querySelector('[data-yfb-tour]'); }

  // The tour: as few steps and words as possible. Step 4 opens the feedback tool and points at its basics
  // (type, Screenshot, Point at it) so people see exactly what to do.
  function inPanel(sel) { return function () { return panel.querySelector('[data-tour="' + sel + '"]'); }; }
  function tourSteps() {
    var tool = [
      { panel: true, target: inPanel('type'), eyebrow: 'Feedback tool', title: 'Pick a type, then say what you noticed',
        text: 'Plain words are perfect. We note the page for you.' },
      { panel: true, target: inPanel('shot'), eyebrow: 'Screenshot', title: 'Show it',
        text: 'Capture the page, then draw or type on it to mark the problem.' },
      { panel: true, target: inPanel('point'), eyebrow: 'Point at it', title: 'Or point at the exact spot',
        text: 'Click the part of the page you mean. Then press Send.', last: true },
    ];
    if (SITE === 'portal') return [
      { wide: true, logo: true, eyebrow: 'Welcome', title: 'The Yondr website preview',
        text: 'Three versions of our website, private to the team. A quick look at how to get around and give feedback.' },
      { target: function () { return document.querySelector('.cards') || document.querySelector('main'); }, eyebrow: 'Choose', title: 'Pick a version',
        text: 'V1 is today’s site. V2 is the redesign, still in progress. V3 is a new design concept.' },
      { target: function () { return document.querySelector('[data-yfb-open]') || launcher; }, eyebrow: 'Feedback', title: 'Give feedback',
        text: 'Here, or in the top bar of any page.' },
    ].concat(tool);
    return [
      { wide: true, logo: true, eyebrow: 'Welcome', title: SITE === 'v1' ? 'This is V1: today’s site, rebuilt' : SITE === 'v3' ? 'This is V3: a new design concept' : 'This is V2: the redesign, in progress',
        text: 'A quick look at how to get around and give feedback.' },
      { target: function () { return bar; }, eyebrow: 'Get around', title: 'Use the top bar',
        text: 'Switch between V1, V2 and V3, or go back to all versions.' },
      { target: function () { return barFb; }, eyebrow: 'Feedback', title: 'Spot something? Click Give feedback',
        text: 'It’s on every page.' },
    ].concat(tool);
  }
  var tourEl = null;
  // Shows a sequence of cards. Each card can spotlight a target (`target()`), and either uses the standard
  // Back / Next / Skip for now buttons or its own `actions`.
  function runCards(steps, startAt, hooks) {
    if (tourEl) return;
    if (state.open) toggle(false);
    hooks = hooks || {};
    var idx = 0, openedPanel = false;
    // Steps marked `panel` show the feedback tool open (on the New tab) behind the tour card.
    function showPanel(want) {
      if (want && !state.open) { state.tab = 'new'; state.detail = null; toggle(true); openedPanel = true; }
      else if (want && state.tab !== 'new') { state.tab = 'new'; state.detail = null; render(); }
      else if (!want && state.open && openedPanel) { toggle(false); openedPanel = false; }
    }
    var veil = el('div', { class: 'veil' });
    var spot = el('div', { class: 'spot hidden' });
    var card = el('div', { class: 'tcard', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'yfb-tour-title' });
    tourEl = el('div', { class: 'tour' }, [veil, spot, card]);
    root.appendChild(tourEl);
    function close(keepPanel) {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      if (tourEl) tourEl.remove();
      tourEl = null;
      if (!keepPanel) showPanel(false);
    }
    function finish(openPanel) {
      close(openPanel);
      if (hooks.onFinish) hooks.onFinish();
      if (openPanel) { if (!state.open) toggle(true); } else if (barFb) barFb.focus(); else launcher.focus();
    }
    function skip() { close(); if (hooks.onSkip) hooks.onSkip(idx); }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); skip(); }
      else if (steps.length > 1 && e.key === 'ArrowRight' && idx < steps.length - 1) { e.preventDefault(); go(idx + 1); }
      else if (steps.length > 1 && e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); go(idx - 1); }
    }
    // A target that is hidden or not laid out has no size; show the step as a centred card instead
    // of spotlighting the top-left corner.
    function visibleTarget(st) {
      var t = st.target && st.target();
      if (!t) return null;
      var r = t.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? t : null;
    }
    function place() {
      if (!tourEl) return;
      var st = steps[idx], t = visibleTarget(st);
      var vw = window.innerWidth, vh = window.innerHeight, cw = card.offsetWidth, ch = card.offsetHeight, gap = 14, m = 12;
      if (!t) {
        spot.classList.add('hidden'); veil.classList.remove('hidden');
        card.style.left = Math.max(m, (vw - cw) / 2) + 'px'; card.style.top = Math.max(m, (vh - ch) / 2) + 'px';
        return;
      }
      var r = t.getBoundingClientRect(), pad = 6;
      var sr = { l: r.left - pad, t: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
      // Keep the ring on screen (targets in the top bar sit near the edges) without cutting through the target,
      // and keep a tall target (e.g. the version cards) from filling the screen.
      var e = 3;
      if (sr.l < e) { sr.w -= e - sr.l; sr.l = e; }
      if (sr.l + sr.w > vw - e) sr.w = vw - e - sr.l;
      if (sr.t < e) { sr.h -= e - sr.t; sr.t = e; }
      if (sr.t + sr.h > vh - m) sr.h = vh - m - sr.t;
      spot.classList.remove('hidden'); veil.classList.add('hidden');
      spot.style.left = sr.l + 'px'; spot.style.top = sr.t + 'px'; spot.style.width = sr.w + 'px'; spot.style.height = sr.h + 'px';
      var opts = [
        [sr.l + sr.w / 2 - cw / 2, sr.t + sr.h + gap],
        [sr.l + sr.w / 2 - cw / 2, sr.t - gap - ch],
        [sr.l - gap - cw, sr.t + sr.h / 2 - ch / 2],
        [sr.l + sr.w + gap, sr.t + sr.h / 2 - ch / 2],
      ];
      var pick = null;
      for (var i = 0; i < opts.length && !pick; i++) {
        var x = Math.min(Math.max(m, opts[i][0]), vw - cw - m), y = opts[i][1];
        if (y >= m && y + ch <= vh - m) {
          var ov = !(x + cw < sr.l || x > sr.l + sr.w || y + ch < sr.t || y > sr.t + sr.h);
          if (!ov) pick = [x, y];
        }
      }
      if (!pick) pick = [Math.max(m, (vw - cw) / 2), vh - ch - m];
      card.style.left = pick[0] + 'px'; card.style.top = pick[1] + 'px';
    }
    function go(i) {
      idx = i;
      if (hooks.onStep) hooks.onStep(i);
      var st = steps[i];
      showPanel(!!st.panel);
      card.className = 'tcard' + (st.wide ? ' wide' : '');
      card.innerHTML = '';
      if (st.logo) card.appendChild(el('img', { class: 'wmk', src: BASE + '/brand/yondr-dark-green.svg', alt: 'Yondr' }));
      card.appendChild(el('p', { class: 'eyebrow', text: st.eyebrow + (steps.length > 1 ? ' · ' + (i + 1) + ' of ' + steps.length : '') }));
      card.appendChild(el('h2', { id: 'yfb-tour-title', text: st.title }));
      if (st.text) card.appendChild(el('p', { text: st.text }));
      if (st.how) card.appendChild(el('ol', {}, st.how.map(function (h, n) {
        return el('li', {}, [el('b', { text: String(n + 1) }), el('strong', { text: h[0] }), el('span', { text: h[1] })]);
      })));
      var primary;
      var buttons;
      if (st.actions) {
        buttons = st.actions.map(function (a) {
          var b = el('button', { class: a.kind || 'primary', type: 'button', text: a.label, onclick: function () { a.run({ finish: finish, skip: skip, close: close, go: go }); } });
          if ((a.kind || 'primary') === 'primary') primary = b;
          return b;
        });
      } else if (st.last) {
        buttons = [el('button', { class: 'ghost', type: 'button', text: 'Done', onclick: function () { finish(false); } })];
        if (i > 0) buttons.unshift(el('button', { class: 'tskip', type: 'button', text: 'Back', onclick: function () { go(i - 1); } }));
        primary = el('button', { class: 'primary', type: 'button', text: 'Try it now', onclick: function () { finish(true); } });
        buttons.push(primary);
      } else {
        buttons = [el('button', { class: 'tskip', type: 'button', text: 'Skip for now', onclick: skip })];
        if (i > 0) buttons.push(el('button', { class: 'tskip', type: 'button', text: 'Back', onclick: function () { go(i - 1); } }));
        primary = el('button', { class: 'primary', type: 'button', text: i === 0 ? 'Start the tour' : 'Next', onclick: function () { go(i + 1); } });
        buttons.push(primary);
      }
      var dots = steps.length > 1 ? el('div', { class: 'tdots', 'aria-hidden': 'true' }, steps.map(function (_, n) { return el('i', { class: n === i ? 'on' : '' }); }))
        : el('div', { class: 'tdots' });
      card.appendChild(el('div', { class: 'tnav' + (st.last ? ' stack' : '') }, [dots].concat(buttons)));
      var t = visibleTarget(st);
      if (t && t.getRootNode() === document) {
        var r = t.getBoundingClientRect();
        if (r.top < 0 || r.top > window.innerHeight * 0.6) { t.scrollIntoView({ block: 'start', behavior: 'smooth' }); setTimeout(place, 450); }
      }
      place();
      // The panel slides in; measure again once it has settled so the spotlight sits on the right control.
      if (st.panel) setTimeout(place, 380);
      if (primary) primary.focus();
    }
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    go(Math.min(Math.max(0, startAt || 0), steps.length - 1));
  }

  // The tour itself. `auto` = we opened it (counts skips, remembers progress); otherwise the person asked for it.
  function startTour(startAt, auto) {
    runCards(tourSteps(), startAt || 0, {
      onStep: function (i) { if (auto) { tour.st = i; saveTour(); } },
      onFinish: function () { tour.d = 1; tour.st = 0; saveTour(); },
      onSkip: function () { if (auto) skippedTour(); },
    });
  }
  // After a skip: point at the Tour button. The second skip is the last time we bring it up.
  function skippedTour() {
    tour.s++;
    saveTour();
    var final = tour.s >= TOUR_SKIPS;
    var where = bar ? 'the Tour button in the top bar' : 'Take the tour at the top of this page';
    runCards([{
      target: tourButton, eyebrow: 'Tour',
      title: final ? 'The tour is here whenever you need it' : 'No problem, pick it up anytime',
      text: final ? 'We won’t bring it up again. Click ' + where + ' to take it whenever you like.'
        : 'Next time you visit, we’ll offer to pick up where you left off. Or click ' + where + ' to take it now.',
      actions: [{ label: 'Got it', run: function (c) { c.close(); if (barFb) barFb.focus(); else launcher.focus(); } }],
    }], 0, {});
  }
  // A returning visitor who skipped or stopped part-way: ask before showing it again.
  function offerResume() {
    var steps = tourSteps(), at = Math.min(tour.st, steps.length - 1), started = at > 0;
    runCards([{
      wide: true, logo: true, eyebrow: 'Quick tour',
      title: started ? 'Pick up where you left off?' : 'Want the quick tour now?',
      text: started ? 'You stopped at step ' + (at + 1) + ' of ' + steps.length + '.'
        : 'Under a minute: getting around, and how to give feedback.',
      actions: [
        { label: 'Not now', kind: 'tskip', run: function (c) { c.skip(); } },
        { label: started ? 'Continue the tour' : 'Start the tour', run: function (c) { c.close(); startTour(at, true); } },
      ],
    }], 0, { onSkip: skippedTour });
  }
  function autoTour() {
    if (tour.d || tour.s >= TOUR_SKIPS || tour.sh) return;
    var partWay = tour.st > 0;
    if (tour.v > TOUR_MAX_VISITS && !partWay) return;
    tour.sh = 1;
    saveTour();
    if (tour.s === 0 && !partWay) startTour(0, true); else offerResume();
  }
  // Pages can offer the tour too (e.g. the version page): any element with data-yfb-tour starts it.
  // Any element with data-yfb-open opens the panel, optionally about one asset (data-yfb-asset, data-yfb-asset-label,
  // data-yfb-type), e.g. a "Feedback" button on each ad in the ad library.
  document.addEventListener('click', function (e) {
    var t = WEBSITE && e.target.closest && e.target.closest('[data-yfb-tour]');
    if (t) { e.preventDefault(); if (!tourEl) startTour(0, false); }
    var o = e.target.closest && e.target.closest('[data-yfb-open]');
    if (o) {
      e.preventDefault();
      if (tourEl) return;
      var id = o.getAttribute('data-yfb-asset');
      openWith({ asset: id, assetLabel: o.getAttribute('data-yfb-asset-label'), type: o.getAttribute('data-yfb-type') });
    }
  });
  if (WEBSITE && window.top === window) setTimeout(autoTour, 700);

  // ------------------------------------------------------------------ public JS API
  function cleanText(v) { v = String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200); return v || null; }
  function openWith(o) {
    o = o || {};
    var id = cleanText(o.asset);
    if (id) {
      if (!state.asset || state.asset.id !== id) setAssetState({ id: id, label: cleanText(o.assetLabel) });
      oneOffAsset = !defaultAsset || defaultAsset.id !== id;
    }
    if (o.type && TYPES.some(function (t) { return t[0] === o.type; })) state.type = o.type;
    state.tab = 'new'; state.detail = null;
    if (state.hidden) { state.hidden = false; store.set('hidden', false); }
    if (state.open) render(); else toggle(true);
  }
  window.YondrFeedback = {
    version: 2,
    project: function () { return PROJECT; },
    open: openWith,
    close: function () { if (state.open) toggle(false); },
    /** The item feedback is about from now on (e.g. a single-page app moved to another ad); null clears it. */
    setAsset: function (id, label) {
      id = cleanText(id);
      defaultAsset = id ? { id: id, label: cleanText(label) } : null;
      oneOffAsset = false;
      setAssetState(defaultAsset);
      if (state.open) render();
    },
    /**
     * Where the launcher tab sits from now on: 'right', 'left' or 'none' (no tab; open the panel from your own button).
     * E.g. the Asset Library hides the tab on asset pages, where its own review tools are about the asset.
     */
    setPosition: function (pos) {
      pos = String(pos || '').trim().toLowerCase();
      if (pos !== 'left' && pos !== 'none') pos = 'right';
      root.classList.remove('pos-right', 'pos-left', 'pos-none');
      root.classList.add('pos-' + pos);
      CFG.position = pos;
    },
    setProject: function (name) {
      var p = String(name || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(p)) throw new Error('YondrFeedback.setProject: use lowercase letters, digits and hyphens');
      PROJECT = p;
      applyProfile();
      if (!TYPES.some(function (t) { return t[0] === state.type; })) state.type = 'idea';
      state.topicPicked = false; autoTopic();
      if (state.open) render();
    },
  };
  try { window.dispatchEvent(new CustomEvent('yondrfeedback:ready')); } catch (e) { /* old browsers */ }

  // ------------------------------------------------------------------ render
  var headEl, bodyEl, footEl;
  function render() {
    panel.innerHTML = '';
    headEl = el('div', { class: 'head' });
    bodyEl = el('div', { class: 'body' });
    footEl = el('div', { class: 'foot' });
    panel.appendChild(headEl);
    panel.appendChild(bodyEl);
    panel.appendChild(footEl);
    renderHead();
    if (state.tab === 'page' && !pageTabOn()) state.tab = 'mine';
    if (state.tab === 'new') renderNew(); else if (state.detail) renderDetail(); else if (state.tab === 'page') renderPage(); else renderMine();
  }
  function renderHead() {
    if (!headEl) return;
    headEl.innerHTML = '';
    var n = state.items ? state.items.length : 0;
    // Closing only closes the panel: the Feedback tab stays on the side of the page so it can be opened again any time.
    // (It used to have a separate "Hide widget" button that removed the tab for good, which people took for Close.)
    var hideBtn = el('button', { class: 'icon-btn', 'aria-label': 'Close feedback', title: 'Close (Esc)', html: ICON.close, onclick: function () { toggle(false); } });
    headEl.appendChild(el('div', { class: 'top' }, [
      el('div', { class: 'brand' }, [el('img', { src: BASE + '/brand/yondr-lichen.svg', alt: 'Yondr' }), el('span', { text: 'Feedback' })]),
      el('div', { style: 'display:flex;gap:2px' }, [
        WEBSITE ? el('button', { class: 'icon-btn', 'aria-label': 'Take the tour', title: 'Take the tour', html: ICON.help, onclick: function () { toggle(false); startTour(0, false); } }) : null,
        hideBtn]),
    ]));
    var tabs = el('div', { class: 'tabs', role: 'tablist' });
    // "On this page" only when an owner turned on "Staff can see everyone's feedback on a page" (me.page_visibility).
    var tabList = [['new', 'New feedback'], ['mine', 'My feedback']];
    if (pageTabOn()) tabList.push(['page', 'On this page']);
    tabList.forEach(function (t) {
      var b = el('button', { class: 'tab', role: 'tab', 'aria-selected': state.tab === t[0] ? 'true' : 'false', text: t[1],
        onclick: function () { state.tab = t[0]; state.detail = null; if (t[0] === 'page') state.page = null; render(); } });
      if (t[0] === 'mine' && n) b.appendChild(el('span', { class: 'count', text: String(n) }));
      if (t[0] === 'mine' && unreadCount()) b.appendChild(el('span', { class: 'new', 'aria-label': 'updates' }));
      tabs.appendChild(b);
    });
    headEl.appendChild(tabs);
  }

  // ---------------------------------------------------------------- new
  function saveDraft() { store.set(draftKey(), state.message); store.set('draft:type', state.type); }

  function renderNew() {
    if (state.lastId) return renderThanks();
    bodyEl.appendChild(el('h3', { text: 'Share your thoughts' }));
    bodyEl.appendChild(el('p', { class: 'sub', text: state.asset ? 'Bugs, design notes, copy edits, ideas — anything about this item helps.'
      : PROFILE && PROFILE.intro ? PROFILE.intro
      : WEBSITE && SITE === 'portal' ? 'Ideas, bugs, design notes, copy edits: anything about either version helps.' : 'Bugs, design notes, copy edits, ideas — anything about this page helps.' }));

    if (state.asset) {
      bodyEl.appendChild(el('div', { class: 'about' }, [
        el('span', { text: 'About' }),
        el('b', { text: state.asset.label || state.asset.id, title: state.asset.id }),
        el('button', { type: 'button', 'aria-label': 'Not about this item (feedback on the page instead)', title: 'Feedback on the page instead', html: ICON.close,
          onclick: function () { oneOffAsset = !!defaultAsset; setAssetState(null); render(); } }),
      ]));
    }
    if (WEBSITE && SITE === 'portal' && !state.asset) {
      // On the version page, people may be thinking about either site.
      bodyEl.appendChild(el('span', { class: 'label', style: 'margin-top:0', text: 'What’s it about?' }));
      var about = el('div', { class: 'chips', role: 'group', 'aria-label': 'Which version' });
      ABOUT.forEach(function (a) {
        about.appendChild(el('button', { class: 'chip', type: 'button', 'aria-pressed': state.about === a[0] ? 'true' : 'false', text: a[1],
          onclick: function () { state.about = a[0]; store.set('draft:about', a[0]); render(); } }));
      });
      bodyEl.appendChild(about);
    }
    bodyEl.appendChild(el('span', { class: 'label', text: 'What kind of feedback?' }));
    var chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Feedback type', 'data-tour': 'type' });
    TYPES.forEach(function (t) {
      chips.appendChild(el('button', { class: 'chip', type: 'button', title: t[2], 'aria-pressed': state.type === t[0] ? 'true' : 'false', text: t[1],
        onclick: function () { state.type = t[0]; saveDraft(); render(); } }));
    });
    bodyEl.appendChild(chips);

    if (TOPICS) {
      // "Which part of the portal?": preselected from the screen; optional.
      var topicSel = el('select', { class: 'select', id: 'yfb-topic' });
      [[''].concat(PROFILE.topicNone || 'Not sure')].concat(TOPICS).forEach(function (t) {
        var o = el('option', { value: t[0], text: t[1] });
        if ((state.topic || '') === t[0]) o.selected = true;
        topicSel.appendChild(o);
      });
      topicSel.addEventListener('change', function () { state.topic = topicSel.value || null; state.topicPicked = true; });
      bodyEl.appendChild(el('label', { class: 'label', for: 'yfb-topic', text: PROFILE.topicLabel || 'Which part?' }));
      bodyEl.appendChild(topicSel);
    }

    bodyEl.appendChild(el('span', { class: 'label', text: 'Details' }));
    // Bug reports may become PUBLIC GitHub issues (auto-fix): say so, and link the notice to the message box.
    var bugNotice = state.type === 'bug';
    var ta = el('textarea', { placeholder: PLACEHOLDER[state.type], 'aria-label': 'Your feedback', 'aria-describedby': bugNotice ? 'yfb-privacy' : null });
    ta.value = state.message;
    ta.addEventListener('input', function () { state.message = ta.value; saveDraft(); updateSend(); });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send(); });
    ta.addEventListener('paste', function (e) {
      var files = [].slice.call((e.clipboardData && e.clipboardData.files) || []).filter(function (f) { return /^image\//.test(f.type); });
      if (files.length) { e.preventDefault(); files.forEach(addFile); }
    });
    bodyEl.appendChild(ta);
    if (bugNotice) bodyEl.appendChild(el('p', { class: 'privacy', id: 'yfb-privacy', text: PRIVACY_NOTICE }));

    var file = el('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
    file.addEventListener('change', function () { [].slice.call(file.files).forEach(addFile); file.value = ''; });
    bodyEl.appendChild(el('div', { class: 'tools' }, [
      el('button', { class: 'tool', type: 'button', html: ICON.camera + 'Screenshot', title: 'Capture this page and mark it up', 'data-tour': 'shot', onclick: captureFlow }),
      el('button', { class: 'tool', type: 'button', html: ICON.target + 'Point at it', title: 'Click the exact element you mean', 'data-tour': 'point', onclick: pickFlow }),
      el('button', { class: 'tool', type: 'button', html: ICON.upload + 'Upload', title: 'Attach an image (or paste / drop one)', onclick: function () { file.click(); } }),
      file,
    ]));

    if (state.pin) {
      bodyEl.appendChild(el('div', { class: 'pin' }, [
        el('span', { html: ICON.target }),
        el('code', { text: state.pin.label, title: state.pin.selector }),
        el('button', { type: 'button', 'aria-label': 'Remove pinned element', html: ICON.close, onclick: function () { state.pin = null; render(); } }),
      ]));
    }
    if (state.shots.length) {
      var shots = el('div', { class: 'shots' });
      state.shots.forEach(function (s, i) {
        shots.appendChild(el('div', { class: 'shot' }, [
          el('img', { src: s.dataUrl, alt: 'Screenshot ' + (i + 1) }),
          el('div', { class: 'acts' }, [
            el('button', { type: 'button', 'aria-label': 'Edit screenshot', html: ICON.edit, onclick: function () { annotate(s.original || s.dataUrl, null, function (r) { if (r) { state.shots[i] = r; render(); } }, s.original); } }),
            el('button', { type: 'button', 'aria-label': 'Remove screenshot', html: ICON.trash, onclick: function () { state.shots.splice(i, 1); render(); } }),
          ]),
        ]));
      });
      bodyEl.appendChild(shots);
    }

    bodyEl.appendChild(el('span', { class: 'label', text: 'How important is it?' }));
    var seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Priority' });
    PRIORITY.forEach(function (p) {
      seg.appendChild(el('button', { type: 'button', 'data-v': p[0], 'aria-pressed': state.priority === p[0] ? 'true' : 'false', text: p[1],
        onclick: function () { state.priority = p[0]; render(); } }));
    });
    bodyEl.appendChild(seg);

    var pageName = PRIVATE ? pageTitle() : location.pathname === '/' ? 'home' : location.pathname;
    bodyEl.appendChild(el('div', { class: 'ctx' }, [
      'On', el('b', { text: WEBSITE && SITE === 'portal' ? 'the version page' : WEBSITE ? SITE.toUpperCase() + ' ' + pageName : projectName(PROJECT) + ' · ' + pageName }),
      '· ' + window.innerWidth + '×' + window.innerHeight,
    ]));
    if (state.error) bodyEl.appendChild(el('div', { class: 'error', role: 'alert', text: state.error }));

    var btn = el('button', { class: 'primary', type: 'button', html: (state.sending ? 'Sending…' : 'Send feedback ') + (state.sending ? '' : ICON.send), onclick: send });
    footEl.appendChild(btn);
    footEl.appendChild(el('div', { class: 'hint' }, [
      el('span', { text: state.me ? 'Sending as ' + state.me.email : '' }),
      el('span', { html: '<kbd>' + MOD + '</kbd> <kbd>Enter</kbd> to send' }),
    ]));
    function updateSend() { btn.disabled = state.sending || !state.message.trim(); }
    updateSend();
    setTimeout(function () { if (!state.message) ta.focus(); }, 30);

    panel.ondragover = function (e) { e.preventDefault(); };
    panel.ondrop = function (e) {
      e.preventDefault();
      [].slice.call(e.dataTransfer.files || []).filter(function (f) { return /^image\//.test(f.type); }).forEach(addFile);
    };
  }

  function renderThanks() {
    var id = state.lastId;
    bodyEl.appendChild(el('div', { class: 'done' }, [
      el('div', { class: 'badge', html: ICON.check }),
      el('h3', { text: 'Thank you!' }),
      el('p', { class: 'sub', text: 'Feedback #' + id + ' is with the team. You’ll see replies and status changes under My feedback.' }),
      el('div', { class: 'row-btns' }, [
        el('button', { class: 'ghost', type: 'button', text: 'View it', onclick: function () { state.lastId = null; openDetail(id); } }),
        el('button', { class: 'primary', style: 'width:auto', type: 'button', text: 'Add another', onclick: function () { state.lastId = null; render(); } }),
      ]),
    ]));
  }

  function addFile(f) {
    if (state.shots.length >= 6) return toast('Up to 6 images per item.');
    var r = new FileReader();
    r.onload = function () { shrink(r.result, function (d) { state.shots.push(d); render(); }); };
    r.readAsDataURL(f);
  }

  function shrink(dataUrl, cb) {
    var img = new Image();
    img.onload = function () {
      var scale = Math.min(1, 2000 / img.width);
      var c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      var out = c.toDataURL('image/webp', 0.86);
      if (out.indexOf('data:image/webp') !== 0) out = c.toDataURL('image/jpeg', 0.86);
      cb({ dataUrl: out, width: c.width, height: c.height, original: dataUrl });
    };
    img.src = dataUrl;
  }

  function context() {
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      userAgent: navigator.userAgent,
      language: navigator.language,
      referrer: (PRIVATE ? String(document.referrer || '').split(/[?#]/)[0] : document.referrer) || null,
      pinned: state.pin,
      section: sectionNow(),
    };
  }

  // ------------------------------------------------------- where on the page
  // The section the person was looking at: taken when the panel opens (what was on screen before the panel covered
  // it), again at submit if they scrolled far since, and from the pinned element when they pointed at something.
  // Only page structure: ids, headings, a CSS path, positions. Never form values or anything typed.
  var SECTION_SEL = 'section, article, [role="region"], [data-section-id], main > *, body > header, body > footer, body > div > header, body > div > footer';
  function topInset() { return bar && offsetOn ? BAR_H : 0; }
  function visibleH(r) { return Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, topInset())); }
  function textOf(n) { return n ? String(n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) : ''; }
  function goodId(id) { return id && !/^yui_|^\d/.test(id) && id.length <= 200 && !(PRIVATE && id.indexOf('@') > -1) ? id : null; }
  function sectionCandidates() {
    var minH = Math.min(200, window.innerHeight * 0.25);
    return [].slice.call(document.querySelectorAll(SECTION_SEL)).filter(function (n) {
      if (n === hostEl || hostEl.contains(n) || n.closest('form') && n.tagName !== 'SECTION') return false;
      var r = n.getBoundingClientRect();
      return r.height >= minH && r.width >= 120;
    });
  }
  function headingIn(n) {
    var hs = n.querySelectorAll('h1, h2, h3, h4, [role="heading"]');
    for (var i = 0; i < hs.length; i++) { var r = hs[i].getBoundingClientRect(); if (r.width && r.height && textOf(hs[i])) return hs[i]; }
    return null;
  }
  // The last heading that starts above `y` (document order), for sections without a heading of their own.
  function headingBefore(n) {
    var all = document.querySelectorAll('h1, h2, h3'), found = null;
    for (var i = 0; i < all.length; i++) {
      if (hostEl.contains(all[i])) continue;
      if (all[i].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) { if (textOf(all[i])) found = all[i]; } else break;
    }
    return found;
  }
  function describeSection(n, all, at) {
    var h = headingIn(n) || headingBefore(n);
    var label = n.getAttribute('aria-label');
    var lb = n.getAttribute('aria-labelledby') && document.getElementById(n.getAttribute('aria-labelledby'));
    var heading = PRIVATE ? '' : textOf(h) || (label ? String(label).trim().slice(0, 120) : '') || textOf(lb);
    // A trail like "Home › How it works › Pricing": the page's h1, the section heading, and the sub-heading nearest
    // the top of the screen inside the section.
    var trail = [];
    var h1 = document.querySelector('h1');
    if (PRIVATE) h1 = null; // private tools: headings can be confidential content (a request's title)
    if (h1 && !hostEl.contains(h1) && textOf(h1)) trail.push(textOf(h1));
    if (heading) trail.push(heading);
    var subs = n.querySelectorAll('h2, h3, h4'), sub = null;
    for (var i = 0; i < subs.length; i++) { var sr = subs[i].getBoundingClientRect(); if (sr.height && sr.top <= window.innerHeight * 0.5) sub = subs[i]; }
    if (sub && textOf(sub) && !PRIVATE) trail.push(textOf(sub));
    trail = trail.filter(function (t, k) { return t && trail.indexOf(t) === k; }).slice(0, 4);
    var r = n.getBoundingClientRect();
    return {
      id: goodId(n.id) || (h && n.contains(h) ? goodId(h.id) : null),
      heading: heading || null,
      selector: cssPath(n),
      tag: n.tagName.toLowerCase(),
      index: all.indexOf(n) + 1 || null, count: all.length || null,
      trail: trail,
      offset: Math.round(topInset() - r.top),
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      at: at,
    };
  }
  function captureSection(at) {
    try {
      var all = sectionCandidates();
      // Innermost section-like elements: a wrapper (an <article> holding the page's <section>s) is not a section.
      var leaves = all.filter(function (n) { return !all.some(function (m) { return m !== n && n.contains(m); }); });
      var best = null, bestH = 0, mid = window.innerHeight / 2;
      leaves.forEach(function (n) {
        var r = n.getBoundingClientRect(), v = visibleH(r);
        if (!v) return;
        // Ties go to the one nearer the middle of the screen.
        var d = Math.abs((Math.max(r.top, 0) + Math.min(r.bottom, window.innerHeight)) / 2 - mid);
        if (v > bestH + 8 || (Math.abs(v - bestH) <= 8 && best && d < best.d)) { best = { n: n, d: d }; bestH = v; }
      });
      if (!best) return { scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) }, viewport: { w: window.innerWidth, h: window.innerHeight }, at: at };
      return describeSection(best.n, leaves, at);
    } catch (e) { return null; }
  }
  function sectionOf(node, at) {
    try {
      var all = sectionCandidates();
      var leaves = all.filter(function (n) { return !all.some(function (m) { return m !== n && n.contains(m); }); });
      for (var n = node; n && n !== document.body; n = n.parentElement) if (all.indexOf(n) > -1) return describeSection(n, leaves, at);
    } catch (e) { /* fall through */ }
    return null;
  }
  // Called at submit: the section from when the panel opened, unless the person has since scrolled more than a third
  // of a screen; the pinned element's section wins.
  function sectionNow() {
    if (state.pin && state.pin.selector) {
      var p = null;
      try { p = document.querySelector(state.pin.selector); } catch (e) { p = null; }
      var ps = p && sectionOf(p, 'pin');
      if (ps) return ps;
    }
    var s = state.section;
    if (!s || !s.scroll || Math.abs(s.scroll.y - window.scrollY) > window.innerHeight / 3) s = captureSection('submit');
    return s;
  }

  // "Open at this spot" links from the admin: #yfb-at=<JSON { id?, s? (selector), y? (scroll y) }>. Only then the
  // widget scrolls to the element (or the saved scroll position), outlines it for a moment and removes the fragment.
  function openAtSpot() {
    var m = /^#yfb-at=(.*)$/.exec(location.hash || '');
    if (!m) return;
    var spot = null;
    try { spot = JSON.parse(decodeURIComponent(m[1])); } catch (e) { spot = null; }
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) { /* ignore */ }
    if (!spot || typeof spot !== 'object') return;
    function go() {
      var byId = typeof spot.id === 'string' && spot.id ? document.getElementById(spot.id) : null, bySel = null;
      if (typeof spot.s === 'string' && spot.s) { try { bySel = document.querySelector(spot.s); } catch (e) { bySel = null; } }
      // The id may be the section's heading: then the section itself (the selector) is the better target.
      var target = byId && bySel && bySel.contains(byId) ? bySel : byId || bySel;
      if (target && hostEl.contains(target)) target = null;
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (target) {
        var y = target.getBoundingClientRect().top + window.scrollY - topInset() - 16;
        window.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' });
        // A fixed outline that follows the element while the page scrolls to it, then goes away.
        var hl = el('div', { class: 'spot-hl' + (reduce ? '' : ' anim'), 'aria-hidden': 'true' });
        root.appendChild(hl);
        var until = Date.now() + 3200;
        (function follow() {
          if (Date.now() > until || !target.isConnected) { hl.remove(); return; }
          var r = target.getBoundingClientRect();
          hl.style.left = (r.left - 4) + 'px'; hl.style.top = (r.top - 4) + 'px';
          hl.style.width = (r.width + 8) + 'px'; hl.style.height = (r.height + 8) + 'px';
          requestAnimationFrame(follow);
        })();
      } else if (typeof spot.y === 'number' && isFinite(spot.y)) {
        window.scrollTo({ top: Math.max(0, spot.y), behavior: reduce ? 'auto' : 'smooth' });
      }
    }
    // Let the page lay itself out (images, fonts) before measuring.
    if (document.readyState === 'complete') setTimeout(go, 300); else window.addEventListener('load', function () { setTimeout(go, 300); }, { once: true });
  }
  openAtSpot();

  function send() {
    if (state.sending || !state.message.trim()) return;
    state.sending = true;
    state.error = '';
    render();
    api('feedback', { method: 'POST', body: {
      type: state.type, priority: state.priority, message: state.message.trim(),
      project: WEBSITE && SITE === 'portal' && !state.asset ? state.about : PROJECT,
      asset: state.asset ? state.asset.id : null, assetLabel: state.asset ? state.asset.label : null,
      url: pageUrl(), path: pagePath(), pageTitle: pageTitle(),
      topic: TOPICS ? state.topic : undefined,
      context: context(), screenshots: state.shots.map(function (s) { return { dataUrl: s.dataUrl, width: s.width, height: s.height }; }),
    } }).then(function (d) {
      state.sending = false;
      state.message = ''; state.shots = []; state.pin = null; state.priority = 'normal';
      state.section = captureSection('open');
      state.topicPicked = false; autoTopic();
      saveDraft();
      state.lastId = d.id;
      render();
      refreshMine();
    }).catch(function (e) {
      state.sending = false;
      state.error = e.message || 'Something went wrong. Please try again.';
      render();
    });
  }

  // ------------------------------------------------------- element picker
  // Private tools: ids that hold an email address (e.g. a switch per person) are never used.
  function idOk(id) { return !!id && !/^yui_|^\d/.test(id) && !(PRIVATE && id.indexOf('@') > -1); }
  function cssPath(node) {
    if (!(node instanceof Element)) return '';
    if (idOk(node.id)) return '#' + CSS.escape(node.id);
    var parts = [];
    while (node && node.nodeType === 1 && node !== document.body && parts.length < 6) {
      var sel = node.tagName.toLowerCase();
      if (idOk(node.id)) { parts.unshift('#' + CSS.escape(node.id)); break; }
      var cls = [].slice.call(node.classList).filter(function (c) { return !/^(yui|preScale|scaleIn|preFade|fadeIn|v1-)/.test(c); }).slice(0, 2);
      if (cls.length) sel += '.' + cls.map(function (c) { return CSS.escape(c); }).join('.');
      var p = node.parentElement;
      if (p) {
        var same = [].slice.call(p.children).filter(function (c) { return c.tagName === node.tagName; });
        if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(sel);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function pickFlow() {
    panel.classList.add('hidden');
    var hl = el('div', { class: 'pick-hl' });
    var tip = el('div', { class: 'pick-tip', html: 'Click the part of the page you mean · <b>Esc</b> to cancel' });
    root.appendChild(hl);
    root.appendChild(tip);
    var current = null;
    function move(e) {
      var t = document.elementFromPoint(e.clientX, e.clientY);
      if (!t || t === hostEl) return;
      current = t;
      var r = t.getBoundingClientRect();
      hl.style.left = r.left + 'px'; hl.style.top = r.top + 'px'; hl.style.width = r.width + 'px'; hl.style.height = r.height + 'px';
    }
    function done(cancel) {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      hl.remove(); tip.remove();
      panel.classList.remove('hidden');
      if (!cancel && current) {
        var r = current.getBoundingClientRect();
        // Private tools: no element text (it can be confidential content); the selector and position say where.
        var txt = PRIVATE ? '' : (current.innerText || current.alt || current.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        state.pin = {
          selector: cssPath(current), tag: current.tagName.toLowerCase(), text: txt,
          rect: { x: Math.round(r.left), y: Math.round(r.top + window.scrollY), w: Math.round(r.width), h: Math.round(r.height) },
          label: current.tagName.toLowerCase() + (txt ? ' · “' + txt.slice(0, 40) + (txt.length > 40 ? '…' : '') + '”' : ''),
        };
      }
      render();
    }
    function click(e) { e.preventDefault(); e.stopPropagation(); done(false); }
    function key(e) { if (e.key === 'Escape') { e.preventDefault(); done(true); } }
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
  }

  // ------------------------------------------------------ screenshot capture
  function captureFlow() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      toast('Screen capture isn’t available in this browser — upload or paste an image instead.');
      return;
    }
    var pinRect = state.pin ? state.pin.rect : null;
    hostEl.style.visibility = 'hidden';
    setOffset(false);
    navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: 5 }, audio: false,
      preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
    }).then(function (stream) {
      var video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      return video.play().then(function () {
        // Let the share prompt disappear and the page repaint before grabbing a frame.
        return new Promise(function (res) { setTimeout(res, 450); });
      }).then(function () {
        var c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        stream.getTracks().forEach(function (t) { t.stop(); });
        return c.toDataURL('image/png');
      });
    }).then(function (png) {
      hostEl.style.visibility = '';
      setOffset(true);
      var preset = null;
      if (pinRect) {
        // Pre-draw a box around the pinned element (capture is the visible tab at device scale).
        preset = { kind: 'box', color: '#c83a2a', vp: { w: window.innerWidth, h: window.innerHeight },
          x: pinRect.x - window.scrollX, y: pinRect.y - window.scrollY - (bar ? BAR_H : 0), w: pinRect.w, h: pinRect.h };
      }
      annotate(png, preset, function (r) { if (r) { state.shots.push(r); } render(); });
    }).catch(function (e) {
      hostEl.style.visibility = '';
      setOffset(true);
      if (e && e.name !== 'NotAllowedError') toast('Couldn’t capture the screen — you can upload or paste an image instead.');
      render();
    });
  }

  // ------------------------------------------------------ annotation editor
  function annotate(src, preset, cb) {
    var img = new Image();
    img.onload = function () { openEditor(img, preset, cb, src); };
    img.src = src;
  }

  function openEditor(img, preset, cb, original) {
    var COLORS = ['#c83a2a', '#daff6b', '#1c300b', '#ffffff', '#1e7bd8'];
    var tool = 'box', color = COLORS[0], shapes = [], drawing = null, crop = null;
    if (preset && preset.vp) {
      var sx = img.width / preset.vp.w, sy = img.height / preset.vp.h;
      shapes.push({ kind: 'box', color: preset.color, x: preset.x * sx, y: preset.y * sy, w: preset.w * sx, h: preset.h * sy, lw: 4 * sx });
    }
    var overlay = el('div', { class: 'annot', role: 'dialog', 'aria-label': 'Mark up screenshot' });
    var canvas = el('canvas');
    canvas.width = img.width; canvas.height = img.height;
    var ctx = canvas.getContext('2d');
    var bar = el('div', { class: 'annot-bar' });
    bar.appendChild(el('span', { class: 'title', text: 'Mark it up' }));
    var tools = [['box', 'Box', ICON.box], ['arrow', 'Arrow', ICON.arrow], ['pen', 'Draw', ICON.pen], ['mark', 'Highlight', ICON.mark],
      ['text', 'Text', ICON.text], ['blur', 'Hide (blur)', ICON.blur], ['crop', 'Crop', ICON.crop]];
    var toolBtns = {};
    tools.forEach(function (t) {
      var b = el('button', { class: 'tb', type: 'button', title: t[1], 'aria-label': t[1], 'aria-pressed': tool === t[0] ? 'true' : 'false', html: t[2],
        onclick: function () { tool = t[0]; Object.keys(toolBtns).forEach(function (k) { toolBtns[k].setAttribute('aria-pressed', k === tool ? 'true' : 'false'); }); } });
      toolBtns[t[0]] = b;
      bar.appendChild(b);
    });
    bar.appendChild(el('span', { class: 'sep' }));
    var sws = [];
    COLORS.forEach(function (c) {
      var b = el('button', { class: 'sw', type: 'button', 'aria-label': 'Colour ' + c, style: 'background:' + c, 'aria-pressed': c === color ? 'true' : 'false',
        onclick: function () { color = c; sws.forEach(function (s) { s.setAttribute('aria-pressed', s === b ? 'true' : 'false'); }); } });
      sws.push(b);
      bar.appendChild(b);
    });
    bar.appendChild(el('span', { class: 'sep' }));
    bar.appendChild(el('button', { class: 'tb', type: 'button', title: 'Undo (' + MOD + (MOD === 'Ctrl' ? '+' : '') + 'Z)', 'aria-label': 'Undo', html: ICON.undo, onclick: undo }));
    bar.appendChild(el('span', { class: 'sep last' }));
    bar.appendChild(el('div', { class: 'end' }, [
      el('button', { class: 'act cancel', type: 'button', text: 'Cancel', onclick: function () { close(null); } }),
      el('button', { class: 'act ok', type: 'button', text: 'Attach screenshot', onclick: finish })]));
    overlay.appendChild(bar);
    overlay.appendChild(el('div', { class: 'annot-stage' }, [canvas]));
    root.appendChild(overlay);
    panel.classList.add('hidden');

    function lw() { return Math.max(3, img.width / 400); }
    function pos(e) {
      var r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) };
    }
    function drawShape(s) {
      ctx.save();
      ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = s.lw || lw(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (s.kind === 'box') { ctx.strokeRect(s.x, s.y, s.w, s.h); }
      else if (s.kind === 'mark') { ctx.globalAlpha = 0.35; ctx.fillRect(s.x, s.y, s.w, s.h); }
      else if (s.kind === 'pen') { ctx.beginPath(); s.pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }); ctx.stroke(); }
      else if (s.kind === 'arrow') {
        var a = Math.atan2(s.y2 - s.y, s.x2 - s.x), h = (s.lw || lw()) * 4.5;
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x2, s.y2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(s.x2, s.y2);
        ctx.lineTo(s.x2 - h * Math.cos(a - 0.45), s.y2 - h * Math.sin(a - 0.45));
        ctx.lineTo(s.x2 - h * Math.cos(a + 0.45), s.y2 - h * Math.sin(a + 0.45));
        ctx.closePath(); ctx.fill();
      } else if (s.kind === 'text') {
        var fs = Math.max(18, img.width / 55);
        ctx.font = '600 ' + fs + 'px "YFB Inter Tight", Arial, sans-serif';
        var w = ctx.measureText(s.text).width;
        ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.fillRect(s.x - 6, s.y - fs, w + 12, fs * 1.35);
        ctx.fillStyle = s.color; ctx.fillText(s.text, s.x, s.y + fs * 0.1);
      } else if (s.kind === 'blur') {
        var x = Math.round(Math.min(s.x, s.x + s.w)), y = Math.round(Math.min(s.y, s.y + s.h)), w2 = Math.round(Math.abs(s.w)), h2 = Math.round(Math.abs(s.h));
        if (w2 > 2 && h2 > 2) {
          var px = Math.max(8, Math.round(img.width / 120));
          var t = document.createElement('canvas'); t.width = Math.max(1, Math.ceil(w2 / px)); t.height = Math.max(1, Math.ceil(h2 / px));
          t.getContext('2d').drawImage(img, x, y, w2, h2, 0, 0, t.width, t.height);
          ctx.imageSmoothingEnabled = false; ctx.drawImage(t, 0, 0, t.width, t.height, x, y, w2, h2);
        }
      }
      ctx.restore();
    }
    function redraw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      shapes.filter(function (s) { return s.kind === 'blur'; }).forEach(drawShape);
      shapes.filter(function (s) { return s.kind !== 'blur'; }).forEach(drawShape);
      if (drawing && drawing.kind !== 'crop') drawShape(drawing);
      var c = drawing && drawing.kind === 'crop' ? drawing : crop;
      if (c) {
        ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.5)';
        var cx = Math.min(c.x, c.x + c.w), cy = Math.min(c.y, c.y + c.h), cw = Math.abs(c.w), ch = Math.abs(c.h);
        ctx.fillRect(0, 0, canvas.width, cy); ctx.fillRect(0, cy + ch, canvas.width, canvas.height - cy - ch);
        ctx.fillRect(0, cy, cx, ch); ctx.fillRect(cx + cw, cy, canvas.width - cx - cw, ch);
        ctx.strokeStyle = '#daff6b'; ctx.lineWidth = lw() * 0.6; ctx.setLineDash([lw() * 3, lw() * 2]); ctx.strokeRect(cx, cy, cw, ch);
        ctx.restore();
      }
    }
    function undo() { if (crop) crop = null; else shapes.pop(); redraw(); }
    canvas.addEventListener('pointerdown', function (e) {
      var p = pos(e);
      canvas.setPointerCapture(e.pointerId);
      if (tool === 'text') { placeText(e, p); return; }
      if (tool === 'pen') drawing = { kind: 'pen', color: color, pts: [p], lw: lw() };
      else if (tool === 'arrow') drawing = { kind: 'arrow', color: color, x: p.x, y: p.y, x2: p.x, y2: p.y, lw: lw() };
      else drawing = { kind: tool, color: color, x: p.x, y: p.y, w: 0, h: 0, lw: lw() };
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drawing) return;
      var p = pos(e);
      if (drawing.kind === 'pen') drawing.pts.push(p);
      else if (drawing.kind === 'arrow') { drawing.x2 = p.x; drawing.y2 = p.y; }
      else { drawing.w = p.x - drawing.x; drawing.h = p.y - drawing.y; }
      redraw();
    });
    canvas.addEventListener('pointerup', function () {
      if (!drawing) return;
      var d = drawing; drawing = null;
      if (d.kind === 'crop') { if (Math.abs(d.w) > 10 && Math.abs(d.h) > 10) crop = d; }
      else if (d.kind === 'pen' ? d.pts.length > 1 : d.kind === 'arrow' ? Math.hypot(d.x2 - d.x, d.y2 - d.y) > 6 : Math.abs(d.w) > 4 && Math.abs(d.h) > 4) {
        if (d.kind === 'box' || d.kind === 'mark' || d.kind === 'blur') { if (d.w < 0) { d.x += d.w; d.w = -d.w; } if (d.h < 0) { d.y += d.h; d.h = -d.h; } }
        shapes.push(d);
      }
      redraw();
    });
    function placeText(e, p) {
      var input = el('input', { class: 'annot-text', type: 'text', placeholder: 'Type, then Enter', style: 'left:' + e.clientX + 'px;top:' + (e.clientY - 18) + 'px' });
      root.appendChild(input);
      setTimeout(function () { input.focus(); }, 0);
      var committed = false;
      function commit() {
        if (committed) return;
        committed = true;
        if (input.value.trim()) shapes.push({ kind: 'text', color: color, x: p.x, y: p.y, text: input.value.trim() });
        input.remove(); redraw();
      }
      input.addEventListener('keydown', function (ev) { ev.stopPropagation(); if (ev.key === 'Enter') commit(); if (ev.key === 'Escape') { committed = true; input.remove(); } });
      input.addEventListener('blur', commit);
    }
    function onKey(e) {
      var typing = shadow.activeElement && shadow.activeElement.tagName === 'INPUT';
      if (e.key === 'Escape') { if (typing) return; e.preventDefault(); close(null); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !typing) { e.preventDefault(); undo(); }
      // Events are retargeted to the shadow host, so look at what has focus inside it: Enter on Cancel or
      // in the text box must not attach the screenshot.
      var f = shadow.activeElement;
      if (e.key === 'Enter' && !(f && /^(INPUT|BUTTON)$/.test(f.tagName))) { e.preventDefault(); finish(); }
    }
    document.addEventListener('keydown', onKey, true);
    function finish() {
      drawing = null;
      var c = crop; crop = null; redraw();
      var out = canvas;
      if (c) {
        var cx = Math.min(c.x, c.x + c.w), cy = Math.min(c.y, c.y + c.h), cw = Math.abs(c.w), ch = Math.abs(c.h);
        out = document.createElement('canvas'); out.width = Math.round(cw); out.height = Math.round(ch);
        out.getContext('2d').drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
      }
      shrink(out.toDataURL('image/png'), function (r) { r.original = original; close(r); });
    }
    function close(result) {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      panel.classList.remove('hidden');
      cb(result);
    }
    redraw();
  }

  // ------------------------------------------------------------ my feedback
  function statusPill(s) { return el('span', { class: 'pill s-' + s, text: STATUS[s] || s }); }
  function typeName(t) { var x = TYPES.filter(function (y) { return y[0] === t; })[0]; return x ? x[1] : t; }

  // Email settings (README "Emails to people"; handbook 06 "Email settings: each person chooses"): three rows, each a
  // choice; the roundup time (and day) only when a roundup is picked. Everything not emailed stays under My feedback.
  var EM_LABELS = {
    asks: [['now', 'Email right away'], ['twice', 'Twice a day (9:00 and 14:00 ET)']],
    mentions: [['now', 'Email right away'], ['hourly', 'Hourly roundup'], ['daily', 'Daily roundup'], ['weekly', 'Weekly roundup'], ['off', 'Off (in the app only)']],
    other: [['off', 'Off (in the app only)'], ['daily', 'Daily roundup'], ['weekly', 'Weekly roundup']],
  };
  var EM_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function emailPrefs() {
    var me = state.me;
    if (!me || typeof me.email_me !== 'boolean' || !me.emails_on) return null;
    var s = me.email_settings || { asks: 'now', mentions: me.email_me ? 'now' : 'off', other: 'off', hour: '09:00', day: 1, working_days: true, choices: { hours: [] } };
    function save(body, ctl) {
      ctl.disabled = true;
      var id = ctl.id;
      function refocus() { var n = bodyEl.querySelector('#' + id); if (n) n.focus(); }
      api('me', { method: 'PATCH', body: body }).then(function (m) {
        state.me = m; toast('Email settings saved'); render(); refocus();
      }).catch(function (e) { ctl.disabled = false; toast(e.message); render(); refocus(); });
    }
    function choice(key, label, hint) {
      var id = 'yfb-em-' + key;
      var sel = el('select', { id: id, class: 'select', 'aria-describedby': id + '-d' }, EM_LABELS[key].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      sel.value = s[key];
      sel.addEventListener('change', function () { var b = {}; b[key] = sel.value; save(b, sel); });
      return el('div', { class: 'sum' }, [el('label', { for: id }, [el('b', { text: label }), el('span', { id: id + '-d', text: hint })]), sel]);
    }
    var kids = [
      el('h3', { id: 'yfb-em-h', text: 'Email settings' }),
      el('p', { class: 'why', text: 'Choose how and how often we email you. What isn’t emailed shows here, under My feedback.' }),
      choice('asks', 'Asked to act', 'A question for you, a review, a comment assigned to you. Never off: someone is waiting.'),
      choice('mentions', 'Mentioned', 'When someone @mentions you. Right away = after 10 minutes, bundled.'),
      choice('other', 'Everything else', 'Replies and status changes on your feedback.'),
    ];
    var daily = s.mentions === 'daily' || s.other === 'daily';
    var weekly = s.mentions === 'weekly' || s.other === 'weekly';
    if (daily || weekly) {
      var hour = el('select', { id: 'yfb-em-hour', class: 'select' }, (s.choices && s.choices.hours || []).map(function (t) {
        var h = parseInt(t, 10);
        return el('option', { value: t, text: (h % 12 || 12) + ':00 ' + (h < 12 ? 'am' : 'pm') + ' ET' });
      }));
      hour.value = s.hour;
      hour.addEventListener('change', function () { save({ hour: hour.value }, hour); });
      var row = [el('label', { for: 'yfb-em-hour' }, [el('b', { text: 'Roundup time' }), el('span', { text: 'One email listing everything since the last; never sent empty.' })]), hour];
      kids.push(el('div', { class: 'sum' }, row));
      if (weekly) {
        var day = el('select', { id: 'yfb-em-day', class: 'select' }, EM_DAYS.map(function (d, i) { return el('option', { value: String(i), text: d }); }));
        day.value = String(s.day);
        day.addEventListener('change', function () { save({ day: Number(day.value) }, day); });
        kids.push(el('div', { class: 'sum' }, [el('label', { for: 'yfb-em-day' }, [el('b', { text: 'Weekly on' })]), day]));
      }
      var wd = el('input', { type: 'checkbox', id: 'yfb-em-wd' });
      wd.checked = s.working_days !== false;
      wd.addEventListener('change', function () { save({ working_days: wd.checked }, wd); });
      kids.push(el('div', { class: 'prefs' }, [wd, el('label', { for: 'yfb-em-wd' }, [el('b', { text: 'Only on working days' })])]));
    }
    return el('section', { class: 'emails', 'aria-labelledby': 'yfb-em-h' }, kids);
  }

  function renderMine() {
    if (!state.items) { bodyEl.appendChild(el('div', { class: 'spinner', 'aria-label': 'Loading' })); return; }
    var here = pagePath();
    var a = state.asset;
    var list = state.filter !== 'page' ? state.items : state.items.filter(function (i) {
      if ((i.project || i.site) !== PROJECT) return false;
      return a ? i.asset === a.id : i.path === here && !i.asset;
    });
    var seg = el('div', { class: 'seg filter', role: 'group', 'aria-label': 'Show' });
    [['page', a ? 'This item' : 'This page'], ['all', 'Everywhere (' + state.items.length + ')']].forEach(function (f) {
      seg.appendChild(el('button', { type: 'button', 'aria-pressed': state.filter === f[0] ? 'true' : 'false', text: f[1], onclick: function () { state.filter = f[0]; render(); } }));
    });
    bodyEl.appendChild(seg);
    if (!list.length) {
      bodyEl.appendChild(el('div', { class: 'empty' }, [
        el('h3', { text: state.filter === 'page' ? 'Nothing here yet' : 'No feedback yet' }),
        el('p', { text: state.filter === 'page' ? 'You haven’t left feedback on this ' + (a ? 'item' : 'page') + '.' : 'Your feedback will appear here with replies from the team.' }),
        el('button', { class: 'ghost', type: 'button', text: 'Leave feedback', onclick: function () { state.tab = 'new'; render(); } }),
      ]));
      var p0 = emailPrefs();
      if (p0) bodyEl.appendChild(p0);
      return;
    }
    list.forEach(function (i) {
      var b = el('button', { class: 'item', type: 'button', onclick: function () { openDetail(i.id); } }, [
        el('div', { class: 'meta' }, [
          el('span', { class: 'pill t', text: typeName(i.type) }), statusPill(i.status),
          el('span', { text: '#' + i.id + ' · ' + ago(i.created_at) }),
          i.comment_count ? el('span', { text: '· ' + i.comment_count + ' repl' + (i.comment_count === 1 ? 'y' : 'ies') }) : null,
          isUnread(i) ? el('span', { class: 'unread', title: 'New activity' }) : null,
        ]),
        el('p', { text: i.message }),
        state.filter === 'all' ? el('div', { class: 'meta', style: 'margin:6px 0 0' }, [el('span', { text: projectName(i.project || i.site) + ' · ' + (i.asset ? (i.asset_label || i.asset) : i.path) })]) : null,
      ]);
      bodyEl.appendChild(b);
    });
    var p1 = emailPrefs();
    if (p1) bodyEl.appendChild(p1);
  }

  // ------------------------------------------------------------ on this page (everyone's feedback; owner setting)
  function pageTabOn() { return !!(state.me && state.me.page_visibility === 'staff'); }
  function pageQuery() {
    var a = state.asset;
    return 'feedback/page?project=' + encodeURIComponent(PROJECT) + (a ? '&asset=' + encodeURIComponent(a.id) : '&path=' + encodeURIComponent(pagePath()));
  }
  function loadPage(q) {
    state.page = { key: q, items: null };
    api(q).then(function (d) {
      if (!state.page || state.page.key !== q) return;
      state.page.items = d.items || [];
      if (state.open && state.tab === 'page') render();
    }).catch(function (e) {
      if (!state.page || state.page.key !== q) return;
      state.page = { key: q, items: [], error: e.message };
      if (state.open && state.tab === 'page') render();
    });
  }
  function renderPage() {
    var a = state.asset;
    var q = pageQuery();
    if (!state.page || state.page.key !== q) loadPage(q);
    bodyEl.appendChild(el('p', { class: 'sub', text: 'What everyone has said about this ' + (a ? 'item' : 'page') + '. Already there? Add your +1 instead of sending it again.' }));
    if (!state.page.items) { bodyEl.appendChild(el('div', { class: 'spinner', 'aria-label': 'Loading' })); return; }
    if (state.page.error) { bodyEl.appendChild(el('p', { class: 'sub', text: state.page.error })); return; }
    if (!state.page.items.length) {
      bodyEl.appendChild(el('div', { class: 'empty' }, [el('h3', { text: 'Nothing here yet' }), el('p', { text: 'Nobody has left feedback on this ' + (a ? 'item' : 'page') + ' yet.' }),
        el('button', { class: 'ghost', type: 'button', text: 'Leave feedback', onclick: function () { state.tab = 'new'; render(); } })]));
      return;
    }
    state.page.items.forEach(function (i) {
      var plus = i.mine ? null : el('button', { class: 'plus', type: 'button', 'aria-pressed': i.my_vote === 1 ? 'true' : 'false',
        'aria-label': (i.my_vote === 1 ? 'Remove your +1' : '+1: me too') + ' (' + (i.score || 0) + ')', text: '+1 · ' + (i.score || 0),
        onclick: function () {
          plus.disabled = true;
          api('feedback/' + i.id + '/vote', { method: 'POST', body: { value: i.my_vote === 1 ? 0 : 1 } }).then(function (d) {
            i.score = d.score; i.my_vote = d.my_vote; render();
          }).catch(function (e) { plus.disabled = false; toast(e.message); });
        } });
      bodyEl.appendChild(el('div', { class: 'pg' }, [
        el('div', { class: 'meta' }, [el('span', { class: 'pill t', text: typeName(i.type) }), statusPill(i.status),
          el('span', { text: (i.mine ? 'You' : i.author_name) + ' · ' + ago(i.created_at) })]),
        i.title ? el('p', { style: 'font-weight:700;margin-bottom:4px', text: i.title }) : null,
        el('p', { text: i.message }),
        el('div', { class: 'acts' }, [plus,
          i.mine ? el('button', { class: 'linkish', type: 'button', style: 'border:0;background:none;padding:0', text: 'Open yours', onclick: function () { openDetail(i.id); } })
            : el('span', { class: 'sub', style: 'margin:0', text: i.score ? i.score + ' agree' : '' })]),
      ]));
    });
  }

  function openDetail(id) {
    state.tab = 'mine';
    state.detail = { id: id, data: null };
    render();
    api('feedback/' + id).then(function (d) {
      state.detail = { id: id, data: d };
      markSeen(d.item);
      if (state.items) state.items.forEach(function (i) { if (i.id === id) markSeen(i); });
      updateDot();
      render();
    }).catch(function (e) { state.detail = null; toast(e.message); render(); });
  }

  function renderDetail() {
    var d = state.detail.data;
    bodyEl.appendChild(el('button', { class: 'back', type: 'button', html: ICON.back + 'All feedback', onclick: function () { state.detail = null; render(); } }));
    if (!d) { bodyEl.appendChild(el('div', { class: 'spinner' })); return; }
    var i = d.item;
    var wrap = el('div', { class: 'detail' });
    wrap.appendChild(el('div', { class: 'meta', style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;color:rgba(30,30,30,.62)' }, [
      el('span', { class: 'pill t', text: typeName(i.type) }), statusPill(i.status), el('span', { text: '#' + i.id + ' · ' + ago(i.created_at) }),
    ]));
    if (i.asset) wrap.appendChild(el('div', { class: 'about', style: 'margin-top:10px' }, [el('span', { text: 'About' }), el('b', { text: i.asset_label || i.asset, title: i.asset })]));
    // A comment pinned to an asset: where it is, and a link that opens the asset with it highlighted.
    if (i.anchor) wrap.appendChild(el('div', { class: 'about', style: 'margin-top:6px' }, [el('span', { text: 'Spot' }), el('b', { text: i.anchor_text || ('Page ' + (i.anchor.page || 1)) }),
      /^https:\/\//.test(i.url || '') ? el('a', { class: 'linkish', href: withComment(i.url, i.id), html: 'Show on the asset ' + ICON.ext }) : null]));
    wrap.appendChild(el('p', { class: 'msg', text: i.message }));
    if (d.attachments.length) {
      var g = el('div', { class: 'gallery' });
      d.attachments.forEach(function (a) {
        var src = API + 'attachments/' + a.id;
        g.appendChild(el('a', { href: src, target: '_blank', rel: 'noopener' }, [el('img', { src: src, alt: 'Screenshot', loading: 'lazy' })]));
      });
      wrap.appendChild(g);
    }
    var here = i.url && i.url !== location.href;
    wrap.appendChild(el('div', { style: 'display:flex;gap:14px;flex-wrap:wrap' }, [
      here ? el('a', { class: 'linkish', href: i.url, html: 'Open page ' + ICON.ext }) : null,
      i.status === 'new' ? el('button', { class: 'linkish danger', type: 'button', style: 'border:0;background:none;padding:0', html: ICON.trash + ' Withdraw',
        onclick: function () {
          if (!confirm('Withdraw this feedback?')) return;
          api('feedback/' + i.id, { method: 'DELETE' }).then(function () { state.detail = null; toast('Feedback withdrawn'); refreshMine(); render(); });
        } }) : null,
    ]));

    var thread = el('div', { class: 'thread' });
    thread.appendChild(el('span', { class: 'label', style: 'margin-top:0', text: d.comments.length ? 'Conversation' : 'No replies yet' }));
    d.comments.forEach(function (c) {
      var mine = state.me && c.author_email === state.me.email;
      var ops = c.author_email === 'yondr-ops'; // automatic comments from Yondr Ops (auto-fix verified, reverted, rejected)
      thread.appendChild(el('div', { class: 'cmt' }, [
        el('div', { class: 'who' }, [mine ? 'You' : ops ? 'Yondr Ops' : c.author_name || c.author_email.split('@')[0], !mine ? el('span', { class: 'team', text: ops ? 'Automatic' : c.kind === 'question' ? 'Question' : 'Web team' }) : null, el('span', { text: ago(c.created_at) })]),
        el('p', { text: c.body }),
      ]));
    });
    var ta = el('textarea', { placeholder: 'Reply to the team…', 'aria-label': 'Reply' });
    var sendBtn = el('button', { type: 'button', 'aria-label': 'Send reply', html: ICON.send, onclick: function () {
      if (!ta.value.trim()) return;
      sendBtn.disabled = true;
      api('feedback/' + i.id + '/comments', { method: 'POST', body: { body: ta.value } }).then(function (nd) {
        state.detail.data = nd; markSeen(nd.item); refreshMine(); render();
      }).catch(function (e) { sendBtn.disabled = false; toast(e.message); });
    } });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') sendBtn.click(); });
    thread.appendChild(el('div', { class: 'reply' }, [ta, sendBtn]));
    wrap.appendChild(thread);
    bodyEl.appendChild(wrap);
  }

  // ------------------------------------------------------------ pinned comments (data-yfb-annotate)
  // Owner's request, 7 Dec 2026: "I want to see the feedback on the flyer itself … the exact spot … the majority of
  // interaction needs to be done on the asset itself." README "Comments pinned to an asset".
  // A page opts in per element: data-yfb-annotate="<asset id>" (+ data-yfb-page, data-yfb-version,
  // data-yfb-asset-label) on an image; data-yfb-comments="<asset id>" on an empty element for the list of comments.
  // The widget then draws numbered pins (Shadow DOM layer over the page), offers "Comment on this" (click a spot or drag
  // an area, or arrow keys + Enter), and opens each thread next to its pin (a bottom sheet on phones). The server decides
  // who sees what (everyone's for the portal's admins and owners, otherwise own only); nothing is filtered here.
  var ANN_STYLES = '\
:host{all:initial}*{box-sizing:border-box}\
.r{--g:#1c300b;--deep:#2a4216;--l:#daff6b;--ow:#f4f9d1;--ob:#1e1e1e;--paper:#fafbf7;--mist:#e7ecdf;--stone:#d3d6c8;--moss:#4f6b35;\
 --sans:"Yondr Milling","YFB Inter Tight","Inter Tight",Arial,sans-serif;--serif:"Yondr Exposure","YFB Fraunces",Fraunces,Georgia,serif;font:400 14px/1.5 var(--sans);color:var(--ob)}\
button,textarea,select{font:inherit;color:inherit}button{cursor:pointer}\
:focus-visible{outline:3px solid var(--g);outline-offset:2px}\
.layer{position:absolute;pointer-events:none}\
.pin{position:absolute;pointer-events:auto;transform:translate(-50%,-50%);min-width:28px;height:28px;padding:0 7px;border-radius:999px;border:2px solid var(--ow);\
 background:var(--g);color:var(--l);font:700 13px/24px var(--sans);text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.35);transition:transform .2s cubic-bezier(.2,.7,.2,1)}\
.pin:hover,.pin.hl{transform:translate(-50%,-50%) scale(1.15)}\
.pin.hl{box-shadow:0 0 0 4px var(--l),0 0 0 6px var(--g),0 2px 10px rgba(0,0,0,.4);animation:pulse 1.2s 2}\
.pin.done{background:var(--mist);color:var(--g);border-color:var(--g)}\
.pin.old{border-style:dashed}\
.pin:focus-visible{outline:3px solid var(--l);outline-offset:3px}\
.area{position:absolute;border:2px dashed var(--g);background:rgba(218,255,107,.16);border-radius:4px;box-shadow:0 0 0 1px rgba(244,249,209,.8)}\
.area.done{border-color:var(--moss);background:transparent}\
.r.nopins .pin,.r.nopins .area{display:none}\
.add{position:absolute;pointer-events:auto;top:8px;right:8px;display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 12px;border-radius:999px;border:1.5px solid var(--stone);\
 background:#fff;color:var(--g);font-weight:700;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.18)}\
.add:hover{border-color:var(--g);background:var(--mist)}\
.cap{position:absolute;inset:0;pointer-events:auto;cursor:crosshair;background:rgba(28,48,11,.06);outline:2px solid var(--g);outline-offset:-2px;touch-action:none}\
.cap:focus-visible{outline:3px solid var(--g);outline-offset:-3px}\
.cap .hint{position:absolute;left:8px;top:8px;right:8px;max-width:max-content;padding:6px 10px;border-radius:10px;background:var(--g);color:var(--ow);font-size:12.5px;font-weight:600;pointer-events:none}\
.cap .cur{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:3px solid var(--g);background:rgba(218,255,107,.6);pointer-events:none}\
.cap .sel{position:absolute;border:2px dashed var(--g);background:rgba(218,255,107,.25);pointer-events:none}\
.pop{position:absolute;pointer-events:auto;width:340px;max-width:calc(100vw - 24px);max-height:min(560px,calc(100vh - 32px));overflow:auto;background:var(--paper);\
 border:1px solid var(--stone);border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.28);padding:14px 16px 16px;animation:rise .2s cubic-bezier(.2,.7,.2,1)}\
.pop.sheet{position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;max-width:none;max-height:72vh;border-radius:20px 20px 0 0;padding-bottom:20px}\
.pop .hd{display:flex;align-items:center;gap:8px;margin-bottom:8px}\
.pop h3{flex:1;margin:0;font:400 18px/1.25 var(--serif);color:var(--g)}\
.x{display:grid;place-items:center;width:36px;height:36px;border-radius:999px;border:1.5px solid var(--stone);background:#fff;color:var(--g)}\
.num{display:inline-grid;place-items:center;min-width:24px;height:24px;padding:0 6px;border-radius:999px;background:var(--g);color:var(--l);font-weight:700;font-size:12px}\
.num.gen{background:var(--mist);color:var(--g)}\
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;color:var(--moss)}\
.where{font-size:12px;color:var(--moss);margin:4px 0 0}\
.warn{margin:8px 0 0;padding:6px 10px;border-radius:10px;background:#fff2c7;color:#6b4e00;font-size:12.5px}\
.msg{margin:8px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}\
.pill{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700;background:var(--mist);color:var(--g)}\
.pill.s-reviewing{background:#fff2c2;color:#6b5100}.pill.s-done{background:var(--g);color:var(--ow)}.pill.s-wont_do,.pill.s-rejected{background:#eee;color:#555}\
.pill.q{background:#dce8ff;color:#1d3f8a}.pill.wait{background:#fff2c7;color:#6b4e00}\
.cm{margin-top:12px;padding-top:10px;border-top:1px solid var(--mist)}\
.cm .who{font-size:12.5px;font-weight:700;color:var(--g);display:flex;flex-wrap:wrap;gap:6px;align-items:center}\
.cm .who span.t{font-weight:400;color:var(--moss)}\
.cm p{margin:3px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}\
label.lb,span.lb{display:block;font-size:12px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--moss);margin:12px 0 6px}\
textarea{display:block;width:100%;min-height:84px;resize:vertical;border:1.5px solid var(--stone);border-radius:10px;background:#fff;padding:9px 12px;font-size:15px;line-height:1.45}\
textarea:focus{outline:0;border-color:var(--g);box-shadow:0 0 0 3px rgba(218,255,107,.7)}\
select{min-height:36px;border:1.5px solid var(--stone);border-radius:10px;background:#fff;padding:0 10px}\
.chips{display:flex;flex-wrap:wrap;gap:6px}\
.chip{min-height:32px;border:1.5px solid var(--stone);background:#fff;border-radius:999px;padding:0 12px;font-size:13px;color:var(--g)}\
.chip[aria-pressed=true]{background:var(--g);border-color:var(--g);color:var(--ow);font-weight:700}\
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center}\
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 14px;border-radius:999px;border:1.5px solid var(--stone);background:#fff;color:var(--g);font-weight:700;font-size:13.5px;white-space:nowrap}\
.btn:hover{border-color:var(--g);background:var(--mist)}\
.btn.pri{background:var(--g);border-color:var(--g);color:var(--ow)}.btn.pri:hover{background:var(--deep)}\
.btn[disabled]{opacity:.45;cursor:not-allowed}\
.btn[aria-pressed=true]{background:var(--g);border-color:var(--g);color:var(--ow)}\
.seg{display:inline-flex;padding:3px;border-radius:999px;background:var(--mist);gap:2px}\
.seg button{border:0;background:transparent;border-radius:999px;min-height:30px;padding:0 12px;font-size:12.5px;font-weight:700;color:var(--moss)}\
.seg button[aria-pressed=true]{background:#fff;color:var(--g);box-shadow:0 1px 3px rgba(28,48,11,.18)}\
.err{margin:8px 0 0;padding:8px 10px;border-radius:10px;background:#fbe4df;color:#a3311f;font-size:13px}\
.list{border:1px solid var(--mist);border-radius:16px;background:#fff;padding:16px}\
.list h2{margin:0;font:400 22px/1.2 var(--serif);color:var(--g)}\
.list .top{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}\
.list .top .sp{flex:1}\
.list .note{margin:4px 0 0;font-size:13px;color:var(--moss)}\
.list ol{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:8px}\
.ent{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;border:1px solid var(--mist);background:var(--paper);border-radius:12px;padding:10px 12px}\
.ent:hover{border-color:var(--moss)}\
.ent[aria-current=true]{border-color:var(--g);box-shadow:0 0 0 2px var(--l)}\
.ent .tx{flex:1;min-width:0}\
.ent .first{display:block;margin-top:2px;overflow-wrap:anywhere;color:var(--ob)}\
.empty{margin:12px 0 0;padding:16px;border:2px dashed var(--stone);border-radius:16px;color:var(--moss);text-align:center}\
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}\
@keyframes rise{from{opacity:0;transform:translateY(6px)}}\
@keyframes pulse{50%{box-shadow:0 0 0 9px rgba(218,255,107,.55),0 0 0 11px var(--g)}}\
@media (max-width:480px){.list{padding:12px}.list h2{font-size:20px}}\
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}';

  var ANN = { data: {}, surfaces: [], hidden: !!store.get('pins-hidden', false), filter: {}, capture: null, pop: null, deep: null, lists: [] };
  try { var dq = new URLSearchParams(location.search).get('comment'); if (/^\d{1,9}$/.test(dq || '')) ANN.deep = +dq; } catch (e) { /* old browsers */ }
  var pinHost = null, pinRoot = null, annLive = null;
  var CLOSED_ST = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
  var REJECTS = [['not_an_issue', 'Not an issue'], ['duplicate', 'Duplicate'], ['cant_reproduce', 'Can’t reproduce'], ['spam', 'Spam'], ['other', 'Other']];
  var phone = function () { return window.innerWidth <= 640; };
  function pct(n) { return Math.round(n * 100) + '%'; }
  function firstWords(t, n) { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function shortWhere(i) {
    if (!i.anchor) return 'General (no exact spot)';
    var t = i.anchor_text || ('Page ' + (i.anchor.page || 1));
    return t.replace(/ \([^)]*\)$/, '');
  }

  function ensureHost() {
    if (pinHost) return;
    pinHost = el('div', { id: 'yondr-feedback-pins', 'data-html2canvas-ignore': '' });
    pinHost.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:30';
    document.body.appendChild(pinHost);
    var sr = pinHost.attachShadow({ mode: 'open' });
    sr.appendChild(el('style', { text: ANN_STYLES }));
    pinRoot = el('div', { class: 'r' + (ANN.hidden ? ' nopins' : '') });
    annLive = el('div', { class: 'sr', role: 'status', 'aria-live': 'polite' });
    pinRoot.appendChild(annLive);
    sr.appendChild(pinRoot);
    pinRoot.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (ANN.capture) stopCapture(true); else if (ANN.pop) closePop(true); } });
  }
  function say(t) { if (annLive) { annLive.textContent = ''; setTimeout(function () { annLive.textContent = t; }, 30); } }

  // Surfaces and lists the page marked. Re-scanned when the page changes (single-page apps).
  function scanAnnotations() {
    var els = Array.prototype.slice.call(document.querySelectorAll('[data-yfb-annotate]'));
    var fresh = {};
    var lists = Array.prototype.slice.call(document.querySelectorAll('[data-yfb-comments]'));
    if (!els.length && !lists.length && !ANN.surfaces.length && !ANN.lists.length) return;
    ensureHost();
    // Surfaces that left the page lose their layer.
    ANN.surfaces = ANN.surfaces.filter(function (s) { if (s.el.isConnected && s.el.hasAttribute('data-yfb-annotate')) return true; s.layer.remove(); if (s.ro) s.ro.disconnect(); return false; });
    els.forEach(function (node) {
      if (ANN.surfaces.some(function (s) { return s.el === node; })) return;
      var asset = cleanText(node.getAttribute('data-yfb-annotate'));
      if (!asset) return;
      var page = parseInt(node.getAttribute('data-yfb-page') || '1', 10) || 1;
      var s = { el: node, asset: asset, page: page, version: cleanText(node.getAttribute('data-yfb-version')),
        label: cleanText(node.getAttribute('data-yfb-surface-label')) || 'Page ' + page,
        assetLabel: cleanText(node.getAttribute('data-yfb-asset-label')), layer: el('div', { class: 'layer' }) };
      s.add = el('button', { class: 'add', type: 'button', 'aria-label': 'Comment on ' + s.label.toLowerCase() + ' of ' + (s.assetLabel || 'this asset'),
        html: ICON.chat.replace('width="20" height="20"', 'width="16" height="16"') + '<span>Comment</span>', onclick: function () { startCapture(s.asset, s); } });
      s.layer.appendChild(s.add);
      pinRoot.appendChild(s.layer);
      if (window.ResizeObserver) { s.ro = new ResizeObserver(queuePlace); s.ro.observe(node); }
      node.addEventListener('load', queuePlace);
      ANN.surfaces.push(s);
    });
    ANN.lists = ANN.lists.filter(function (l) { return l.el.isConnected; });
    lists.forEach(function (node) {
      if (ANN.lists.some(function (l) { return l.el === node; })) return;
      var asset = cleanText(node.getAttribute('data-yfb-comments'));
      if (!asset) return;
      node.textContent = '';
      var host = el('div');
      node.appendChild(host);
      var sr = host.attachShadow({ mode: 'open' });
      sr.appendChild(el('style', { text: ANN_STYLES }));
      var box = el('div', { class: 'r' });
      sr.appendChild(box);
      node.setAttribute('data-yfb-ready', '');
      ANN.lists.push({ el: node, asset: asset, box: box });
      fresh[asset] = 1; // a page shown again (single-page apps) gets the latest comments
    });
    var assets = {};
    Object.keys(fresh).forEach(function (a) { if (ANN.data[a] && ANN.data[a].state !== 'loading') loadAnnotations(a); });
    ANN.surfaces.forEach(function (s) { assets[s.asset] = 1; });
    ANN.lists.forEach(function (l) { assets[l.asset] = 1; });
    Object.keys(assets).forEach(function (a) { if (!ANN.data[a]) loadAnnotations(a); });
    drawAll();
    // The page moved on (single-page apps): a thread or composer whose spot is gone closes.
    if (ANN.pop && ANN.pop.anchorEl && !ANN.pop.anchorEl.isConnected && !ANN.pop.composer) closePop(false);
  }

  function loadAnnotations(asset) {
    var prev = ANN.data[asset];
    ANN.data[asset] = { state: prev && prev.items ? 'ok' : 'loading', items: prev ? prev.items : null, scope: prev ? prev.scope : null, can_manage: prev ? prev.can_manage : false };
    drawAll();
    // A GET: api() tries it three times on a network error or a 5xx.
    return api('annotations?project=' + encodeURIComponent(PROJECT) + '&asset=' + encodeURIComponent(asset)).then(function (d) {
      var n = 0;
      d.items.forEach(function (i) { i.n = ++n; });
      ANN.data[asset] = { state: 'ok', items: d.items, scope: d.scope, can_manage: !!d.can_manage, via: d.via };
      if (!(asset in ANN.filter)) ANN.filter[asset] = d.can_manage ? 'open' : 'all';
      drawAll();
      if (ANN.deep) {
        var hit = d.items.filter(function (i) { return i.id === ANN.deep; })[0];
        if (hit) { ANN.deep = null; setTimeout(function () { select(hit, true); }, 60); }
      }
    }).catch(function (e) {
      ANN.data[asset] = { state: 'error', error: e.message, items: prev && prev.items, scope: prev && prev.scope, can_manage: prev && prev.can_manage };
      drawAll();
    });
  }
  function itemsShown(asset) {
    var d = ANN.data[asset];
    if (!d || !d.items) return [];
    var f = ANN.filter[asset] || 'all';
    return d.items.filter(function (i) { return f === 'all' || (f === 'open' ? i.open : !i.open); });
  }
  function findItem(id) {
    for (var a in ANN.data) { var it = (ANN.data[a].items || []).filter(function (i) { return i.id === id; })[0]; if (it) return it; }
    return null;
  }

  // ---- pins
  function drawAll() { drawPins(); ANN.lists.forEach(drawList); place(); }
  function drawPins() {
    if (!pinRoot) return;
    pinRoot.classList.toggle('nopins', ANN.hidden);
    ANN.surfaces.forEach(function (s) {
      Array.prototype.slice.call(s.layer.querySelectorAll('.pin,.area')).forEach(function (p) { p.remove(); });
      itemsShown(s.asset).forEach(function (i) {
        var a = i.anchor;
        if (!a || a.surface !== s.asset || (a.page || 1) !== s.page) return;
        var old = !!(a.version && s.version && a.version !== s.version);
        if (a.w && a.h) {
          var ar = el('div', { class: 'area' + (i.open ? '' : ' done'), 'aria-hidden': 'true' });
          ar.style.left = pct(a.x); ar.style.top = pct(a.y); ar.style.width = pct(a.w); ar.style.height = pct(a.h);
          s.layer.insertBefore(ar, s.add);
        }
        var label = 'Comment ' + i.n + ' by ' + (i.author_name || 'a colleague') + ': ' + firstWords(i.message, 60) + (i.open ? '' : ' (done)') + (old ? ' (on an earlier version)' : '');
        var pin = el('button', { class: 'pin' + (i.open ? '' : ' done') + (old ? ' old' : ''), type: 'button', 'data-id': i.id, 'aria-label': label, title: label, text: String(i.n),
          onclick: function () { openThread(i, pin); } });
        pin.style.left = pct(a.w ? a.x + a.w / 2 : a.x); pin.style.top = pct(a.h ? a.y + a.h / 2 : a.y);
        s.layer.insertBefore(pin, s.add);
      });
    });
    // An open thread follows its (redrawn) pin.
    if (ANN.pop && ANN.pop.itemId) {
      var np = pinOf(ANN.pop.itemId);
      if (np) { ANN.pop.anchorEl = np; ANN.pop.back = np; if (ANN.pop.hl) np.classList.add('hl'); }
    }
  }
  var placeQueued = false;
  function queuePlace() { if (placeQueued) return; placeQueued = true; requestAnimationFrame(function () { placeQueued = false; place(); }); }
  function place() {
    if (!pinHost) return;
    var o = pinHost.getBoundingClientRect();
    ANN.surfaces.forEach(function (s) {
      var r = s.el.getBoundingClientRect();
      var show = r.width > 8 && r.height > 8;
      s.layer.style.display = show ? '' : 'none';
      if (!show) return;
      s.layer.style.left = (r.left - o.left) + 'px'; s.layer.style.top = (r.top - o.top) + 'px';
      s.layer.style.width = r.width + 'px'; s.layer.style.height = r.height + 'px';
      // The Comment button only where there is room for it.
      s.add.style.display = r.width >= 160 && r.height >= 90 && !ANN.capture ? '' : 'none';
    });
    if (ANN.pop && !ANN.pop.sheet) positionPop();
  }
  window.addEventListener('resize', queuePlace);
  window.addEventListener('scroll', queuePlace, true);
  window.addEventListener('load', queuePlace);

  function pinOf(id) { return pinRoot && pinRoot.querySelector('.pin[data-id="' + id + '"]'); }
  function surfaceOf(i) {
    return i && i.anchor && ANN.surfaces.filter(function (s) { return s.asset === i.anchor.surface && s.page === (i.anchor.page || 1); })[0];
  }
  function highlight(id) {
    Array.prototype.slice.call(pinRoot.querySelectorAll('.pin.hl')).forEach(function (p) { p.classList.remove('hl'); });
    var p = pinOf(id);
    if (p) p.classList.add('hl');
    ANN.lists.forEach(function (l) { Array.prototype.slice.call(l.box.querySelectorAll('.ent')).forEach(function (b) { b.setAttribute('aria-current', b.getAttribute('data-id') === String(id) ? 'true' : 'false'); }); });
  }
  // From the list or a ?comment= link: show the pin (scrolling the page to it), highlight it and open its thread.
  function select(i, fromLink) {
    var s = surfaceOf(i);
    if (ANN.hidden && s) setHidden(false);
    if (((ANN.filter[i.asset] === 'open' && !i.open) || (ANN.filter[i.asset] === 'done' && i.open))) { ANN.filter[i.asset] = 'all'; drawAll(); }
    if (s) {
      var r = s.el.getBoundingClientRect();
      var y = r.top + r.height * (i.anchor.y || 0);
      if (y < 80 || y > window.innerHeight - 80) window.scrollTo({ top: window.scrollY + y - window.innerHeight / 3, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    setTimeout(function () {
      place();
      highlight(i.id);
      openThread(i, pinOf(i.id) || null, fromLink);
    }, s ? 350 : 0);
  }
  function setHidden(h) {
    ANN.hidden = h; store.set('pins-hidden', h);
    if (h && ANN.pop && ANN.pop.anchorEl && ANN.pop.anchorEl.classList.contains('pin')) closePop(false);
    drawAll();
    say(h ? 'Pins hidden' : 'Pins shown');
  }

  // ---- "Comment on this": click a spot or drag an area (or arrow keys + Enter)
  function startCapture(asset, first) {
    closePop(false);
    if (ANN.capture) stopCapture(false);
    var targets = ANN.surfaces.filter(function (s) { return s.asset === asset && s.layer.style.display !== 'none'; });
    if (!targets.length) { openWith({ asset: asset }); return; }
    ANN.capture = { asset: asset, caps: [] };
    targets.forEach(function (s) {
      var cur = { x: 0.5, y: 0.5 }, start = null, selBox = null, moved = false;
      var cursor = el('div', { class: 'cur' });
      cursor.style.display = 'none';
      var cap = el('div', { class: 'cap', tabindex: '0', role: 'button',
        'aria-label': s.label + ': choose the spot. Click it or drag over an area, or use the arrow keys and press Enter. Escape cancels.' }, [
        el('div', { class: 'hint', text: phone() ? 'Tap the spot, or drag over an area' : 'Click the spot, or drag over an area · Esc cancels' }), cursor]);
      function rel(e) { var r = cap.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)), r: r }; }
      cap.addEventListener('pointerdown', function (e) { e.preventDefault(); start = rel(e); moved = false; try { cap.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } });
      cap.addEventListener('pointermove', function (e) {
        if (!start) return;
        var p = rel(e);
        if (!moved && Math.abs(p.x - start.x) * p.r.width < 6 && Math.abs(p.y - start.y) * p.r.height < 6) return;
        moved = true;
        if (!selBox) { selBox = el('div', { class: 'sel' }); cap.appendChild(selBox); }
        selBox.style.left = pct(Math.min(p.x, start.x)); selBox.style.top = pct(Math.min(p.y, start.y));
        selBox.style.width = (Math.abs(p.x - start.x) * 100) + '%'; selBox.style.height = (Math.abs(p.y - start.y) * 100) + '%';
      });
      cap.addEventListener('pointerup', function (e) {
        if (!start) return;
        var p = rel(e), a = start; start = null;
        if (moved) {
          var x = Math.min(p.x, a.x), y = Math.min(p.y, a.y), w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
          picked(s, { x: x, y: y, w: w, h: h });
        } else picked(s, { x: a.x, y: a.y });
      });
      cap.addEventListener('keydown', function (e) {
        var step = e.shiftKey ? 0.01 : 0.05, k = e.key;
        if (k === 'Enter' || k === ' ') { e.preventDefault(); picked(s, { x: cur.x, y: cur.y }); return; }
        var d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
        if (!d) return;
        e.preventDefault();
        cur.x = Math.min(1, Math.max(0, cur.x + d[0])); cur.y = Math.min(1, Math.max(0, cur.y + d[1]));
        cursor.style.display = ''; cursor.style.left = pct(cur.x); cursor.style.top = pct(cur.y);
        say(pct(cur.x) + ' across, ' + pct(cur.y) + ' down');
      });
      cap.addEventListener('focus', function () { cursor.style.display = ''; cursor.style.left = pct(cur.x); cursor.style.top = pct(cur.y); });
      s.layer.appendChild(cap);
      ANN.capture.caps.push(cap);
    });
    place();
    var f = (first && targets.indexOf(first) > -1 ? ANN.capture.caps[targets.indexOf(first)] : ANN.capture.caps[0]);
    f.focus({ preventScroll: true });
    say('Choose the spot: click it, or use the arrow keys and press Enter. Escape cancels.');
    ANN.lists.forEach(drawList);
  }
  function stopCapture(focusBack) {
    if (!ANN.capture) return;
    var asset = ANN.capture.asset;
    ANN.capture.caps.forEach(function (c) { c.remove(); });
    ANN.capture = null;
    place();
    ANN.lists.forEach(drawList);
    if (focusBack) {
      var b = ANN.lists.filter(function (x) { return x.asset === asset; }).map(function (x) { return x.box.querySelector('[data-add]'); })
        .filter(function (x) { return x && x.getClientRects().length; })[0];
      if (b) b.focus();
    }
  }
  function picked(s, spot) {
    stopCapture(false);
    var r = s.el.getBoundingClientRect();
    var anchor = { surface: s.asset, page: s.page, x: +spot.x.toFixed(4), y: +spot.y.toFixed(4), label: s.label };
    if (spot.w > 0.01 && spot.h > 0.01) { anchor.w = +spot.w.toFixed(4); anchor.h = +spot.h.toFixed(4); }
    if (s.version) anchor.version = s.version;
    if (r.height) anchor.ar = +(r.width / r.height).toFixed(3);
    // A temporary marker where the comment will go.
    var tmp = el('div', { class: 'pin', 'aria-hidden': 'true', text: '+' });
    tmp.style.left = pct(anchor.w ? anchor.x + anchor.w / 2 : anchor.x); tmp.style.top = pct(anchor.h ? anchor.y + anchor.h / 2 : anchor.y);
    s.layer.appendChild(tmp);
    var tmpArea = null;
    if (anchor.w) { tmpArea = el('div', { class: 'area', 'aria-hidden': 'true' }); tmpArea.style.left = pct(anchor.x); tmpArea.style.top = pct(anchor.y); tmpArea.style.width = pct(anchor.w); tmpArea.style.height = pct(anchor.h); s.layer.appendChild(tmpArea); }
    composer(s, anchor, tmp, function () { tmp.remove(); if (tmpArea) tmpArea.remove(); });
  }

  // ---- popovers (composer and thread): next to the pin; a bottom sheet on phones
  function openPop(anchorEl, build, onClose) {
    closePop(false);
    var sheet = phone();
    var pop = el('div', { class: 'pop' + (sheet ? ' sheet' : ''), role: 'dialog', 'aria-modal': 'false' });
    ANN.pop = { el: pop, anchorEl: anchorEl, sheet: sheet, onClose: onClose, back: anchorEl };
    build(pop);
    pinRoot.appendChild(pop);
    // The feedback tab would sit over a bottom sheet: hidden while it is open.
    if (sheet) launcher.classList.add('hidden');
    positionPop();
    // On a phone the sheet covers the bottom of the screen: bring the spot above it.
    if (sheet && anchorEl && anchorEl.isConnected) {
      var ar = anchorEl.getBoundingClientRect(), free = window.innerHeight - pop.offsetHeight - 16;
      if (ar.bottom > free) window.scrollBy(0, ar.bottom - free);
      else if (ar.top < 72) window.scrollBy(0, ar.top - 72);
    }
    var f = pop.querySelector('textarea') || pop.querySelector('h3');
    if (f) { if (f.tagName === 'H3') f.setAttribute('tabindex', '-1'); f.focus({ preventScroll: !sheet }); }
    return pop;
  }
  function positionPop() {
    var p = ANN.pop;
    if (!p || p.sheet || !pinHost) return;
    var o = pinHost.getBoundingClientRect();
    var a = p.anchorEl && p.anchorEl.isConnected ? p.anchorEl.getBoundingClientRect() : null;
    var w = p.el.offsetWidth, h = p.el.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var left, top;
    if (a) {
      left = a.right + 12;
      if (left + w > vw - 56) left = a.left - 12 - w; // keep clear of the feedback tab on the right
      if (left < 8) left = Math.max(8, Math.min(vw - w - 8, a.left + a.width / 2 - w / 2));
      top = left === a.right + 12 || left === a.left - 12 - w ? a.top - 12 : a.bottom + 10;
      top = Math.max(8, Math.min(top, vh - h - 8));
    } else { left = Math.max(8, (vw - w) / 2); top = Math.max(8, (vh - h) / 2); }
    p.el.style.left = (left - o.left) + 'px'; p.el.style.top = (top - o.top) + 'px';
  }
  function closePop(focusBack) {
    var p = ANN.pop;
    if (!p) return;
    ANN.pop = null;
    p.el.remove();
    if (p.sheet && !state.open && !state.hidden) launcher.classList.remove('hidden');
    if (p.onClose) p.onClose();
    if (focusBack && p.back && p.back.isConnected && p.back.focus) p.back.focus();
  }
  document.addEventListener('pointerdown', function (e) {
    if (!ANN.pop || !pinHost) return;
    var path = e.composedPath ? e.composedPath() : [];
    if (path.indexOf(ANN.pop.el) > -1 || path.indexOf(ANN.pop.anchorEl) > -1) return;
    if (ANN.lists.some(function (l) { return path.indexOf(l.el) > -1; })) return;
    if (ANN.pop.composer) return; // a draft is never thrown away by a stray click
    closePop(false);
  }, true);

  function composer(s, anchor, tmp, cleanup) {
    var type = TYPES.some(function (t) { return t[0] === 'design'; }) ? 'design' : TYPES[0][0];
    var ta, post, errBox;
    openPop(tmp, function (pop) {
      var chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Type' });
      function drawChips() {
        chips.innerHTML = '';
        TYPES.forEach(function (t) {
          chips.appendChild(el('button', { class: 'chip', type: 'button', 'aria-pressed': t[0] === type ? 'true' : 'false', text: t[1], title: t[2], onclick: function () { type = t[0]; drawChips(); } }));
        });
      }
      drawChips();
      ta = el('textarea', { id: 'yfb-ann-msg', placeholder: PLACEHOLDER[type] || 'What should change here?', maxlength: '10000' });
      errBox = el('div', { class: 'err', role: 'alert' }); errBox.hidden = true;
      post = el('button', { class: 'btn pri', type: 'button', text: 'Post comment', onclick: submit });
      pop.appendChild(el('div', { class: 'hd' }, [el('h3', { text: 'New comment' }), el('button', { class: 'x', type: 'button', 'aria-label': 'Cancel', html: ICON.close, onclick: function () { closePop(true); } })]));
      pop.appendChild(el('p', { class: 'where', text: (s.assetLabel ? s.assetLabel + ' · ' : '') + describe(anchor) }));
      pop.appendChild(el('span', { class: 'lb', text: 'Type' }));
      pop.appendChild(chips);
      pop.appendChild(el('label', { class: 'lb', for: 'yfb-ann-msg', text: 'Your comment' }));
      pop.appendChild(ta);
      pop.appendChild(errBox);
      pop.appendChild(el('div', { class: 'acts' }, [post, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: function () { closePop(true); } })]));
      ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') submit(); });
    }, cleanup);
    if (ANN.pop) { ANN.pop.composer = true; ANN.pop.back = s.add; }
    function submit() {
      var msg = ta.value.trim();
      if (!msg || post.disabled) { if (!msg) ta.focus(); return; }
      post.disabled = true; post.textContent = 'Posting…'; errBox.hidden = true;
      // A change: sent once, never retried (a retry could post it twice).
      api('feedback', { method: 'POST', body: {
        type: type, priority: 'normal', message: msg, project: PROJECT, asset: s.asset, assetLabel: s.assetLabel,
        url: withComment(pageUrl(), null), path: pagePath(), pageTitle: pageTitle(), topic: TOPICS ? (routeInfo().topic || null) : undefined,
        context: { viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 }, userAgent: navigator.userAgent, language: navigator.language },
        anchor: anchor, screenshots: [],
      } }).then(function (d) {
        ANN.pop.composer = false;
        closePop(false);
        toast('Comment pinned');
        refreshMine();
        return loadAnnotations(s.asset).then(function () { highlight(d.id); var p = pinOf(d.id); if (p) p.focus({ preventScroll: true }); say('Comment pinned'); });
      }).catch(function (e) {
        post.disabled = false; post.textContent = 'Post comment';
        errBox.hidden = false; errBox.textContent = (e.message || 'Your comment wasn’t posted.') + ' Your text is still here: try again.';
      });
    }
  }
  /** The URL with ?comment=<id> set (or removed for null). */
  function withComment(url, id) {
    try { var u = new URL(url); u.hash = ''; if (id == null) u.searchParams.delete('comment'); else u.searchParams.set('comment', String(id)); return u.toString(); } catch (e) { return url; }
  }
  function describe(a) {
    var cx = a.w ? a.x + a.w / 2 : a.x, cy = a.h ? a.y + a.h / 2 : a.y;
    var v = cy < 1 / 3 ? 'top' : cy < 2 / 3 ? 'middle' : 'bottom', h = cx < 1 / 3 ? 'left' : cx < 2 / 3 ? 'centre' : 'right';
    var reg = v === 'middle' && h === 'centre' ? 'centre' : v + '-' + h;
    return (a.label || 'Page ' + (a.page || 1)) + ', ' + (a.w ? 'area at ' : '') + reg;
  }

  function openThread(i, pinEl, fromLink) {
    highlight(i.id);
    // A general comment opens next to its entry in the list that is on screen (a page may have one per layout).
    var anchorEl = pinEl || ANN.lists.map(function (l) { return l.box.querySelector('.ent[data-id="' + i.id + '"]'); })
      .filter(function (b) { return b && b.getClientRects().length; })[0] || null;
    var body;
    openPop(anchorEl, function (pop) {
      pop.setAttribute('aria-labelledby', 'yfb-th-' + i.id);
      pop.appendChild(el('div', { class: 'hd' }, [
        el('span', { class: 'num' + (i.anchor ? '' : ' gen'), 'aria-hidden': 'true', text: i.anchor ? String(i.n) : 'G' }),
        el('h3', { id: 'yfb-th-' + i.id, text: 'Comment ' + i.n }),
        el('button', { class: 'x', type: 'button', 'aria-label': 'Close', html: ICON.close, onclick: function () { closePop(true); } })]));
      body = el('div', {}, [el('p', { class: 'note', text: 'Loading\u2026' })]);
      pop.appendChild(body);
    }, function () { highlight(null); });
    if (ANN.pop) { ANN.pop.itemId = i.id; ANN.pop.hl = true; }
    loadThread(i, body);
  }
  function loadThread(i, body) {
    return api('feedback/' + i.id).then(function (d) { renderThread(i, d, body); }).catch(function (e) {
      body.innerHTML = '';
      body.appendChild(el('p', { class: 'err', text: 'This comment couldn’t be loaded. ' + (e.message || '') }));
      body.appendChild(el('div', { class: 'acts' }, [el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: function () { loadThread(i, body); } })]));
    });
  }
  function renderThread(i, d, body) {
    var it = d.item, acc = d.access || { via: it.mine ? 'own' : 'admin', can_status: !it.mine };
    var owner = state.me && state.me.role === 'owner';
    body.innerHTML = '';
    var s = surfaceOf(i);
    body.appendChild(el('div', { class: 'meta' }, [el('b', { text: it.author_name || 'A colleague' }), el('span', { text: '· ' + ago(it.created_at) + ' ·' }),
      el('span', { class: 'pill', text: typeName(it.type) }), el('span', { class: 'pill s-' + it.status, text: STATUS[it.status] || it.status })]));
    body.appendChild(el('p', { class: 'where', text: it.anchor ? (it.anchor_text || describe(it.anchor)) : 'General comment (no exact spot)' }));
    if (it.anchor && it.anchor.version && s && s.version && it.anchor.version !== s.version)
      body.appendChild(el('p', { class: 'warn', text: 'Left on an earlier version of this asset: the spot may have moved.' }));
    body.appendChild(el('p', { class: 'msg', text: it.message }));
    d.comments.forEach(function (c) {
      body.appendChild(el('div', { class: 'cm' }, [
        el('div', { class: 'who' }, [c.author_name || (c.author_email === 'yondr-ops' ? 'Yondr Ops' : 'The team'), c.kind === 'question' ? el('span', { class: 'pill q', text: 'Question' }) : null, el('span', { class: 't', text: ago(c.created_at) })]),
        el('p', { text: c.body })]));
    });
    var lastQ = d.comments.length && d.comments[d.comments.length - 1];
    var waiting = it.mine && lastQ && lastQ.kind === 'question' && lastQ.author_name !== 'You';
    if (waiting) body.appendChild(el('p', { class: 'warn', text: 'There’s a question for you: answer it below.' }));
    // Reply, or (anyone but the author) ask a follow-up question.
    var asking = false;
    var seg = null;
    if (!it.mine) {
      seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Send as' });
      var drawSeg = function () {
        seg.innerHTML = '';
        [[false, 'Reply'], [true, 'Ask a question']].forEach(function (o) {
          seg.appendChild(el('button', { type: 'button', 'aria-pressed': asking === o[0] ? 'true' : 'false', text: o[1], onclick: function () { asking = o[0]; drawSeg(); ta.placeholder = asking ? 'What do you need to know?' : 'Reply…'; } }));
        });
      };
      drawSeg();
    }
    var ta = el('textarea', { id: 'yfb-th-r-' + it.id, placeholder: it.mine ? (waiting ? 'Your answer…' : 'Add to your comment…') : 'Reply…' });
    var errBox = el('div', { class: 'err', role: 'alert' }); errBox.hidden = true;
    var send = el('button', { class: 'btn pri', type: 'button', text: it.mine && waiting ? 'Send answer' : 'Send', onclick: function () {
      var v = ta.value.trim();
      if (!v || send.disabled) return;
      send.disabled = true; errBox.hidden = true;
      api('feedback/' + it.id + '/comments', { method: 'POST', body: { body: v, kind: asking ? 'question' : undefined } }).then(function (nd) {
        renderThread(i, nd, body); say(asking ? 'Question sent' : 'Reply sent'); loadAnnotations(i.asset);
      }).catch(function (e) { send.disabled = false; errBox.hidden = false; errBox.textContent = (e.message || 'Not sent.') + ' Your text is still here.'; });
    } });
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send.click(); });
    body.appendChild(el('label', { class: 'lb', for: 'yfb-th-r-' + it.id, text: it.mine ? (waiting ? 'Your answer' : 'Reply') : 'Reply or ask' }));
    if (seg) body.appendChild(seg);
    body.appendChild(ta);
    body.appendChild(errBox);
    var acts = el('div', { class: 'acts' }, [send]);
    function change(path, payload, done) {
      Array.prototype.slice.call(acts.querySelectorAll('button')).forEach(function (b) { b.disabled = true; });
      return api(path, { method: path.indexOf('decision') > -1 ? 'POST' : 'PATCH', body: payload }).then(function (nd) {
        renderThread(i, nd, body); say(done); loadAnnotations(i.asset);
        if (nd.item && nd.item.implement && nd.item.implement.state === 'questions') toast('Yondr Ops has a few questions first: answer them in the dashboard.');
      }).catch(function (e) { toast(e.message); renderThread(i, d, body); });
    }
    if (acc.can_status && !owner) {
      if (CLOSED_ST.indexOf(it.status) < 0) acts.appendChild(el('button', { class: 'btn', type: 'button', text: 'Mark done', onclick: function () { change('feedback/' + it.id, { status: 'done' }, 'Marked done'); } }));
      else if (it.status === 'done') acts.appendChild(el('button', { class: 'btn', type: 'button', text: 'Reopen', onclick: function () { change('feedback/' + it.id, { status: 'reviewing' }, 'Reopened'); } }));
    }
    body.appendChild(acts);
    // Owners keep their decisions (Implement, Later, Deny, Reject) right here on the asset.
    if (owner) {
      var waitingDecision = ['new', 'reviewing', 'agreed', 'planned'].indexOf(it.status) > -1;
      var dec = el('div', { class: 'acts', role: 'group', 'aria-label': 'Owner decision' });
      if (waitingDecision) {
        var cat = el('select', { 'aria-label': 'Why reject it?' }, REJECTS.map(function (r) { return el('option', { value: r[0], text: r[1] }); }));
        dec.appendChild(el('button', { class: 'btn pri', type: 'button', text: 'Implement', onclick: function () { change('feedback/' + it.id + '/decision', { action: 'implement' }, 'Implement started'); } }));
        dec.appendChild(el('button', { class: 'btn', type: 'button', text: 'Later', onclick: function () { change('feedback/' + it.id + '/decision', { action: 'later' }, 'Parked for later'); } }));
        dec.appendChild(el('button', { class: 'btn', type: 'button', text: 'Deny', onclick: function () { change('feedback/' + it.id + '/decision', { action: 'deny', reason: ta.value.trim() || undefined }, 'Denied'); } }));
        dec.appendChild(el('button', { class: 'btn', type: 'button', text: 'Reject', onclick: function () { change('feedback/' + it.id + '/decision', { action: 'reject', category: cat.value }, 'Rejected'); } }));
        dec.appendChild(cat);
      } else if (['later', 'wont_do', 'rejected', 'already_fixed'].indexOf(it.status) > -1) {
        dec.appendChild(el('button', { class: 'btn', type: 'button', text: 'Reopen', onclick: function () { change('feedback/' + it.id + '/decision', { action: 'reopen' }, 'Reopened'); } }));
      } else if (it.status === 'done') {
        dec.appendChild(el('button', { class: 'btn', type: 'button', text: 'Reopen', onclick: function () { change('feedback/' + it.id, { status: 'reviewing' }, 'Reopened'); } }));
      }
      if (dec.childNodes.length) { body.appendChild(el('span', { class: 'lb', text: 'Owner decision' })); body.appendChild(dec); }
    }
    if (acc.via === 'admin') body.appendChild(el('p', { class: 'where' }, [el('a', { href: BASE + '/admin#item-' + it.id, target: '_blank', rel: 'noopener', text: 'Open in the feedback dashboard' })]));
    positionPop();
  }

  // ---- the list beside the asset (keyboard path to every pin)
  function drawList(l) {
    var box = l.box, d = ANN.data[l.asset];
    box.innerHTML = '';
    var wrap = el('section', { class: 'list', 'aria-labelledby': 'yfb-cl-h' });
    var all = d && d.items ? d.items : [];
    var shown = itemsShown(l.asset);
    var hasSurface = ANN.surfaces.some(function (s) { return s.asset === l.asset; });
    var top = el('div', { class: 'top' }, [el('h2', { id: 'yfb-cl-h', text: 'Comments' + (all.length ? ' (' + all.length + ')' : '') }), el('span', { class: 'sp' })]);
    if (hasSurface) {
      top.appendChild(el('button', { class: 'btn pri', type: 'button', 'data-add': '', 'aria-pressed': ANN.capture && ANN.capture.asset === l.asset ? 'true' : 'false',
        text: ANN.capture && ANN.capture.asset === l.asset ? 'Cancel' : 'Comment on this',
        onclick: function () { if (ANN.capture) stopCapture(true); else startCapture(l.asset); } }));
      top.appendChild(el('button', { class: 'btn', type: 'button', 'aria-pressed': ANN.hidden ? 'true' : 'false', text: ANN.hidden ? 'Show pins' : 'Hide pins', onclick: function () { setHidden(!ANN.hidden); } }));
    }
    top.appendChild(el('button', { class: 'btn', type: 'button', text: 'General comment', title: 'A comment about the whole asset, not one spot',
      onclick: function () { var s = ANN.surfaces.filter(function (x) { return x.asset === l.asset; })[0]; openWith({ asset: l.asset, assetLabel: s && s.assetLabel }); } }));
    wrap.appendChild(top);
    if (!d || d.state === 'loading' && !d.items) {
      wrap.appendChild(el('p', { class: 'note', text: 'Loading comments…' }));
    } else if (d.state === 'error' && !d.items) {
      wrap.appendChild(el('p', { class: 'err', role: 'alert', text: 'Comments couldn’t be loaded. Try again.' }));
      wrap.appendChild(el('div', { class: 'acts' }, [el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: function () { loadAnnotations(l.asset); } })]));
    } else {
      wrap.appendChild(el('p', { class: 'note', text: d.scope === 'all' ? 'Everyone’s comments on this asset.' : 'Your comments on this asset, with the team’s replies and questions.' }));
      if (d.can_manage || all.some(function (i) { return !i.open; })) {
        var seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
        [['open', 'Open'], ['done', 'Done'], ['all', 'All']].forEach(function (o) {
          var n = all.filter(function (i) { return o[0] === 'all' || (o[0] === 'open' ? i.open : !i.open); }).length;
          seg.appendChild(el('button', { type: 'button', 'aria-pressed': (ANN.filter[l.asset] || 'all') === o[0] ? 'true' : 'false', text: o[1] + ' ' + n,
            onclick: function () { ANN.filter[l.asset] = o[0]; drawAll(); } }));
        });
        wrap.appendChild(el('div', { class: 'acts' }, [seg]));
      }
      if (!shown.length) {
        wrap.appendChild(el('p', { class: 'empty', text: all.length ? 'Nothing here with this filter.' : hasSurface ? 'No comments yet. Choose Comment on this, then click the spot.' : 'No comments yet.' }));
      } else {
        var ol = el('ol');
        shown.forEach(function (i) {
          ol.appendChild(el('li', {}, [el('button', { class: 'ent', type: 'button', 'data-id': String(i.id), 'aria-current': 'false',
            'aria-label': (i.anchor ? 'Comment ' + i.n : 'General comment ' + i.n) + ' by ' + (i.author_name || 'a colleague') + ', ' + shortWhere(i) + ': ' + firstWords(i.message, 80),
            onclick: function (e) { select(i); } }, [
            el('span', { class: 'num' + (i.anchor ? '' : ' gen'), 'aria-hidden': 'true', text: i.anchor ? String(i.n) : 'G' }),
            el('span', { class: 'tx' }, [
              el('span', { class: 'meta' }, [el('b', { text: i.author_name || 'A colleague' }), el('span', { text: '· ' + typeName(i.type) + ' · ' + ago(i.created_at) }),
                el('span', { class: 'pill s-' + i.status, text: STATUS[i.status] || i.status }),
                i.replies ? el('span', { text: i.replies + (i.replies === 1 ? ' reply' : ' replies') }) : null,
                i.awaiting_author ? el('span', { class: 'pill wait', text: i.mine ? 'Question for you' : 'Waiting for an answer' }) : null]),
              el('span', { class: 'first', text: firstWords(i.message, 140) }),
              el('span', { class: 'meta', text: shortWhere(i) })]),
          ])]));
        });
        wrap.appendChild(ol);
      }
      if (d.state === 'error') wrap.appendChild(el('p', { class: 'err', role: 'alert' }, ['Comments couldn’t be refreshed. ', el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: function () { loadAnnotations(l.asset); } })]));
    }
    box.appendChild(wrap);
  }

  var scanTimer = null;
  function queueScan() { clearTimeout(scanTimer); scanTimer = setTimeout(scanAnnotations, 150); }
  new MutationObserver(function (muts) {
    for (var k = 0; k < muts.length; k++) {
      var t = muts[k].target;
      if (pinHost && (t === pinHost || pinHost.contains(t))) continue;
      queueScan(); return;
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-yfb-annotate', 'data-yfb-page', 'data-yfb-version', 'data-yfb-comments'] });
  scanAnnotations();

  // JS API additions (pinned comments).
  window.YondrFeedback.refreshComments = function () { Object.keys(ANN.data).forEach(loadAnnotations); };
  /** { scope: 'all' | 'own', counts: { <asset>: { total, open } } }: counts only for people who see everyone's comments. */
  window.YondrFeedback.commentCounts = function (assets) {
    var ids = (assets || []).map(cleanText).filter(Boolean).slice(0, 24);
    if (!ids.length) return Promise.resolve({ scope: 'own', counts: {} });
    return api('annotations/counts?project=' + encodeURIComponent(PROJECT) + '&asset=' + encodeURIComponent(ids.join(',')));
  };
  try { window.dispatchEvent(new CustomEvent('yondrfeedback:comments-ready')); } catch (e) { /* old browsers */ }
  } // boot
})();
