// Your profile (/email): who you are (photo, name, email, role; the admin's profile picture opens this page), then
// Email settings: the same choices as the widget's Email settings (src/notify.js, README "Emails to
// people"; handbook 06 "Email settings: each person chooses"). Three rows, each a choice; the roundup time, day and
// "Only on working days" appear only when a roundup is picked. CSP-clean: no inline scripts or handlers.
(function () {
  'use strict';
  var box = document.getElementById('settings');
  var status = document.getElementById('status');
  var LABELS = {
    asks: [['now', 'Email right away'], ['twice', 'Email twice a day (9:00 and 14:00 Eastern)']],
    mentions: [['now', 'Email right away'], ['hourly', 'Hourly roundup'], ['daily', 'Daily roundup'], ['weekly', 'Weekly roundup'], ['off', 'Off (in the app only)']],
    other: [['off', 'Off (in the app only)'], ['daily', 'Daily roundup'], ['weekly', 'Weekly roundup']],
  };
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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
  function hourLabel(t) { var h = parseInt(t, 10); return (h % 12 || 12) + ':00 ' + (h < 12 ? 'am' : 'pm'); }
  var ROLE = { owner: 'Feedback owner', admin: 'Feedback admin' };
  // The profile header: the Google photo (or initials) from the shared avatar kit, name, email and role.
  function profile(me) {
    var av = document.getElementById('pf-av');
    if (window.YondrAvatar && !av.firstChild) {
      av.appendChild(window.YondrAvatar.el(me.email, { name: me.name || '', size: 'lg' }));
      window.YondrAvatar.load().catch(function () {});
    }
    document.getElementById('pf-h').textContent = me.name || 'Your profile';
    document.getElementById('pf-who').textContent = [me.email, ROLE[me.role] || 'Yondr staff'].join(' · ');
    document.getElementById('back').hidden = !me.isAdmin;
  }
  var focusId = null;
  function render(me) {
    profile(me);
    var s = me.email_settings;
    box.textContent = '';
    if (!me.emails_on) box.appendChild(el('p', { class: 'intro', text: 'Emails are off for this tool right now; your choices apply once they are on.' }));
    function row(key, label, hint) {
      var id = 'em-' + key;
      var sel = el('select', { id: id, class: 'y-input', 'aria-describedby': id + '-d' }, LABELS[key].map(function (o) { return el('option', { value: o[0], text: o[1], selected: s[key] === o[0] }); }));
      sel.addEventListener('change', function () { var b = {}; b[key] = sel.value; save(b, sel); });
      box.appendChild(el('div', { class: 'row' }, [el('label', { for: id }, [el('b', { text: label })]), sel, el('p', { id: id + '-d', text: hint })]));
    }
    row('asks', 'Asked to act', 'A question about your feedback, a review you were named for, a comment assigned to you. Never off: work would stall. Reminders after 2 and 5 working days.');
    row('mentions', 'Mentioned', 'When someone @mentions you. Right away means after 10 minutes, three or more in one email.');
    row('other', 'Everything else', 'Replies and status changes on your feedback. Off means you see them in the app only.');
    var weekly = s.mentions === 'weekly' || s.other === 'weekly';
    if (weekly || s.mentions === 'daily' || s.other === 'daily') {
      var hour = el('select', { id: 'em-hour', class: 'y-input' }, s.choices.hours.map(function (t) { return el('option', { value: t, text: hourLabel(t) + ' Eastern', selected: s.hour === t }); }));
      hour.addEventListener('change', function () { save({ hour: hour.value }, hour); });
      box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-hour' }, [el('b', { text: 'Roundup time' })]), hour,
        el('p', { text: 'A roundup is one email listing everything since the last one. It is never sent empty.' })]));
      if (weekly) {
        var day = el('select', { id: 'em-day', class: 'y-input' }, DAYS.map(function (d, i) { return el('option', { value: String(i), text: d, selected: s.day === i }); }));
        day.addEventListener('change', function () { save({ day: Number(day.value) }, day); });
        box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-day' }, [el('b', { text: 'Weekly roundup on' })]), day]));
      }
      var wd = el('input', { type: 'checkbox', id: 'em-wd', checked: s.working_days });
      wd.addEventListener('change', function () { save({ working_days: wd.checked }, wd); });
      box.appendChild(el('div', { class: 'row' }, [el('label', { for: 'em-wd' }, [el('b', { text: 'Only on working days' })]), wd,
        el('p', { text: 'Monday to Friday. A weekend weekly roundup then comes on Monday.' })]));
    }
    if (focusId && document.getElementById(focusId)) document.getElementById(focusId).focus();
  }
  function save(body, ctl) {
    ctl.disabled = true;
    focusId = ctl.id;
    api('PATCH', body).then(function (me) { render(me); say('Saved. Changes apply to the next email.'); })
      .catch(function (e) { ctl.disabled = false; say(e.message, true); });
  }
  api('GET').then(render).catch(function (e) { box.textContent = ''; say(e.message, true); });
})();
