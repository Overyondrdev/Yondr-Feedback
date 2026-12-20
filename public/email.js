// Email settings page (/email): the same three choices as the widget's Email settings (src/notify.js, README "Emails to
// people"). Mentions on/off, Daily summary off or a time (Eastern), Asked to act always on (locked). CSP-clean: no
// inline scripts or handlers.
(function () {
  'use strict';
  var box = document.getElementById('settings');
  var status = document.getElementById('status');
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = !!attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function api(method, body) {
    return fetch('/api/me', { method: method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json', 'x-yondr-feedback': '1' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong'); return d; }); });
  }
  function say(text, bad) { status.textContent = text; status.className = 'status' + (bad ? ' bad' : ''); }
  function label(t) { var h = parseInt(t, 10); return (h % 12 || 12) + ':00 ' + (h < 12 ? 'am' : 'pm'); }
  function render(me) {
    var s = me.email_settings || { mentions: me.email_me, summary: null, summary_times: [] };
    box.textContent = '';
    if (!me.emails_on) box.appendChild(el('p', { class: 'intro', text: 'Emails are off for this tool right now; your choices apply once they are on.' }));
    var asks = el('input', { type: 'checkbox', id: 'em-asks', checked: true, disabled: true, 'aria-describedby': 'em-asks-d' });
    var men = el('input', { type: 'checkbox', id: 'em-mentions', checked: s.mentions, 'aria-describedby': 'em-mentions-d' });
    var sel = el('select', { id: 'em-summary', class: 'y-input', 'aria-describedby': 'em-summary-d' }, [el('option', { value: '', text: 'Off', selected: !s.summary })]
      .concat((s.summary_times || []).map(function (t) { return el('option', { value: t, text: label(t) + ' Eastern', selected: s.summary === t }); })));
    box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-asks' }, [el('b', { text: 'Asked to act' }), ' ', el('span', { class: 'lock', text: '(always on)' })]), asks,
      el('p', { id: 'em-asks-d', text: 'A question about your feedback, a review you were named for, a comment assigned to you: emailed right away, with at most two reminders. These can’t be turned off: work would stall without them.' })]));
    box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-mentions' }, [el('b', { text: 'Mentions' })]), men,
      el('p', { id: 'em-mentions-d', text: 'When someone @mentions you. Sent after 10 minutes; three or more come as one email; at most 10 a day.' })]));
    box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-summary' }, [el('b', { text: 'Daily summary' })]), sel,
      el('p', { id: 'em-summary-d', text: 'Everything else (replies, status changes) as one email on working days. Off by default; never sent when there is nothing new.' })]));
    men.addEventListener('change', function () { save({ mentions: men.checked }, men); });
    sel.addEventListener('change', function () { save({ summary: sel.value || null }, sel); });
  }
  function save(body, ctl) {
    ctl.disabled = true;
    api('PATCH', body).then(function (me) {
      render(me);
      say('Saved.');
    }).catch(function (e) { ctl.disabled = false; say(e.message, true); });
  }
  api('GET').then(render).catch(function (e) { box.textContent = ''; say(e.message, true); });
})();
