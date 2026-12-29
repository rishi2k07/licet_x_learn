/* LICET PYQ Vault: browser logic. All data lives on the server; only the theme and text size are stored on this device. */
(() => {
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const fmt = s => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
const SEMS = [1, 2, 3, 4, 5, 6, 7, 8];
const TYPES = ['Internal', 'Semester', 'Full year'];
const REMIND = 45;                              // minutes between water reminders
const WEEKDAYS = 'SMTWTFS';

let me = null;                                  // logged-in user: {name, reg, role, dept}
let home = null;                                // latest /api/home payload (students)
let papersCache = [];
let DEPTS = {}, UNITS = {};
let sylSem = 1;
let counts = [];                                // repeated questions, for practice games
let guess = null, flip = null, boss = null;
let lastRoster = null, draft = {};
let authRole = 'student', authMode = 'login';
const chatHistory = [];

/* ---------- network ---------- */
async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET'), headers: {}, credentials: 'same-origin' };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const res = await fetch('/api' + path, init);
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && me) {          // session ended (logged out elsewhere or expired)
    me = null; home = null; resetBoss();
    show('loginView');
    $('#authMsg').textContent = 'Your session has ended. Please log in again.';
    throw new Error('Session ended.');
  }
  if (!res.ok) { const err = new Error(data.error || 'Something went wrong. Please try again.'); err.status = res.status; throw err; }
  return data;
}

/* ---------- theme and text size (device settings, kept in this browser) ---------- */
function setLook(name) {
  document.documentElement.dataset.theme = name;
  $$('[data-look]').forEach(b => b.setAttribute('aria-pressed', b.dataset.look === name));
  localStorage.setItem('pyqLook', name);
  if (home) renderWellness();
}
const savedLook = () => localStorage.getItem('pyqLook') || 'vivid';
$$('[data-look]').forEach(b => b.onclick = () => setLook(b.dataset.look));

function setBigText(on) {
  document.body.style.zoom = on ? 1.15 : 1;
  $('#bigText').checked = on;
  localStorage.setItem('pyqBig', on ? '1' : '0');
}
$('#bigText').onchange = e => setBigText(e.target.checked);

/* ---------- views ---------- */
function menu(open) { $('#help').hidden = !open; $('#menuBtn').setAttribute('aria-expanded', open); }
$('#menuBtn').onclick = () => menu($('#help').hidden);

function show(view) {
  menu(false);
  $('#menuBtn').hidden = view !== 'homeView';
  ['homeView', 'loginView', 'studentView', 'adminView'].forEach(v => $('#' + v).hidden = v !== view);
  $('#looks').hidden = view !== 'studentView';
  $('#loginIcon').hidden = view === 'studentView' || view === 'adminView';
  document.documentElement.dataset.theme =
    view === 'adminView' ? 'admin' : view === 'loginView' ? 'vivid' : savedLook();
}

function renderAuth() {
  const admin = authRole === 'admin';
  $('#studentModes').hidden = admin;
  $('#studentLogin').hidden = admin || authMode !== 'login';
  $('#studentSignup').hidden = admin || authMode !== 'signup';
  $('#adminLogin').hidden = !admin;
  $('#asStudent').setAttribute('aria-pressed', !admin);
  $('#asAdmin').setAttribute('aria-pressed', admin);
  $('#modeLogin').setAttribute('aria-pressed', authMode === 'login');
  $('#modeSignup').setAttribute('aria-pressed', authMode === 'signup');
  $('#authMsg').textContent = '';
}
$('#asStudent').onclick = () => { authRole = 'student'; renderAuth(); };
$('#asAdmin').onclick = () => { authRole = 'admin'; renderAuth(); };
$('#modeLogin').onclick = () => { authMode = 'login'; renderAuth(); };
$('#modeSignup').onclick = () => { authMode = 'signup'; renderAuth(); };
$('#loginIcon').onclick = $('#getStarted').onclick = () => { renderAuth(); show('loginView'); };
$('#brand').onclick = () => {
  if ($('#studentView').hidden && $('#adminView').hidden) show('homeView');
  else if (me && me.role === 'student') tab('home');
};
// A missing photo is removed, leaving the coloured panel behind it
$$('#homeView img').forEach(i => { i.onerror = () => i.remove(); if (i.complete && !i.naturalWidth) i.remove(); });

/* ---------- auth ---------- */
async function withForm(form, action) {
  const btn = form.querySelector('button');
  btn.disabled = true;
  $('#authMsg').textContent = '';
  try {
    const user = await action();
    form.reset();
    await enter(user);
  } catch (err) {
    $('#authMsg').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}
$('#studentLogin').onsubmit = e => {
  e.preventDefault(); const f = e.target;
  withForm(f, async () => (await api('/auth/login', { body: { reg: f.elements.reg.value, pass: f.elements.pass.value } })).user);
};
$('#studentSignup').onsubmit = e => {
  e.preventDefault(); const f = e.target;
  withForm(f, async () => (await api('/auth/signup', {
    body: { name: f.elements.name.value, reg: f.elements.reg.value, dept: f.elements.dept.value, pass: f.elements.pass.value, listed: f.elements.listed.checked },
  })).user);
};
$('#adminLogin').onsubmit = e => {
  e.preventDefault(); const f = e.target;
  withForm(f, async () => (await api('/auth/admin', { body: { user: f.elements.user.value, pass: f.elements.pass.value } })).user);
};
$$('[data-logout]').forEach(b => b.onclick = async () => {
  await api('/auth/logout', { body: {} }).catch(() => {});
  me = null; home = null; counts = []; guess = null; flip = null;
  resetBoss(); chatHistory.length = 0;
  show('homeView');
});

async function enter(user) {
  me = user;
  if (user.role === 'admin') return enterAdmin();
  return enterStudent();
}

async function enterStudent() {
  show('studentView');
  $('#hello').textContent = 'Hi ' + me.name;
  $('#myDept').textContent = me.dept || '';
  $('#chat').innerHTML = '';
  chatHistory.length = 0;
  say('Ask me about a subject, a study plan, or anything else.', 'bot');
  resetBoss();
  await loadHome();
  tab('home');
  loadPapers();
  counts = await api('/practice/counts').catch(() => []);
  guess = null; flip = null;
  sylSem = home.me.sem || 1;
  $('#dept').value = me.dept || Object.keys(DEPTS)[0];
  showSyllabus();
}

/* ---------- home (dashboard, study, streak, XP, wellness) ---------- */
async function loadHome() {
  home = await api('/home');
  applyPrefs();
  renderHome();
}
async function refreshHome() {
  try { home = await api('/home'); renderHome(); } catch { /* try again on the next tick */ }
}
async function patchMe(body) {
  home = await api('/me', { method: 'PATCH', body });
  applyPrefs();
  renderHome();
}
function applyPrefs() {
  const m = home.me;
  $('#goal').value = m.goal;
  $('#defSem').value = m.sem || '';
  $('#hideName').checked = m.hide;
  $('#shareVisit').checked = m.listed;
  $('#examDate').value = m.exam || '';
  $('#fSem').value = m.sem || '';
  $('#bed').value = m.bed || '23:00';
}

function renderHome() {
  if (!home) return;
  const { me: m, study, att, xp, ready, daysToExam, water } = home;
  const tiles = [
    ['attendance', 'Attendance', att.pct === null ? 'No record' : att.pct + '%'],
    ['papers', 'Top questions ready', `${ready.done}/${ready.total}`],
    ['practice', 'XP earned', xp.total],
    ['syllabus', 'Days to exam', daysToExam === null || daysToExam < 0 ? 'Not set' : daysToExam],
  ];
  $('#dash').innerHTML = tiles.map(([to, label, value]) => `<button data-go="${to}">${label}<b>${value}</b></button>`).join('');

  const hrs = study.todaySeconds / 3600;
  $('#goalText').textContent = `${fmt(study.todaySeconds)} of ${m.goal}h` + (hrs >= m.goal ? ' · Goal reached!' : '');
  $('#goalBar').style.width = Math.min(100, (hrs / m.goal) * 100) + '%';

  const max = Math.max(3600, ...study.last7.map(d => d.seconds));
  $('#chart').innerHTML = study.last7.map(d =>
    `<span><i><u style="height:${(d.seconds / max) * 100}%"></u></i>${WEEKDAYS[weekday(d.day)]}<br>${(d.seconds / 3600).toFixed(1)}h</span>`).join('');
  $('#week').innerHTML = study.last7.map(d =>
    `<span><i class="${d.studied ? 'on' : ''}" title="${d.studied ? 'Studied' : 'Not studied'}"></i>${WEEKDAYS[weekday(d.day)]}</span>`).join('');

  $('#streak').textContent = study.streak + (study.streak === 1 ? ' day' : ' days');
  $('#today').textContent = fmt(study.todaySeconds);
  $('#totals').textContent = `Today. Last 7 days: ${fmt(study.weekSeconds)}. All time: ${fmt(study.allSeconds)}.`;
  $('#timer').textContent = study.running ? 'Stop studying' : 'Start studying';
  $('#level').textContent = 'Level ' + xp.level;
  $('#xpBar').style.width = xp.inLevel / 4 + '%';
  $('#xp').textContent = `${xp.inLevel} of 400 XP towards the next level`;
  $('#days').textContent = m.exam ? (daysToExam < 0 ? 'Date passed' : daysToExam + ' days') : 'Set a date';

  $('#board').innerHTML = home.board.map((u, i) => `<p>${i + 1}. ${esc(u.name)}, ${u.xp} XP</p>`).join('') || '<p>No students yet.</p>';
  $('#visitors').innerHTML = home.visitors.map(v =>
    `<p><b>${esc(v.name)}</b>, ${esc(v.dept)}<br>${new Date(v.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p>`).join('')
    || '<p>No visitors yet.</p>';
  $('#visitNote').textContent = 'Only students who chose to share their visit appear here.';

  renderAttendance();
  renderWellness();
}
const weekday = dayStr => new Date(dayStr + 'T12:00:00Z').getUTCDay();

$('#dash').onclick = e => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.go === 'syllabus') $('#examDate').focus();
  else tab(b.dataset.go);
};
$('#timer').onclick = async () => { home = await api('/study/toggle', { body: {} }); renderHome(); };
$('#examDate').onchange = e => patchMe({ exam: e.target.value });
$('#goal').onchange = () => patchMe({ goal: +$('#goal').value });
$('#defSem').onchange = () => patchMe({ sem: $('#defSem').value });
$('#hideName').onchange = () => patchMe({ hide: $('#hideName').checked });
$('#shareVisit').onchange = () => patchMe({ listed: $('#shareVisit').checked });

setInterval(() => {
  if (!me || me.role !== 'student' || $('#studentView').hidden) return;
  if (home && home.study.running) refreshHome(); else renderWellness();
}, 30000);

/* ---------- attendance (a student sees only their own record) ---------- */
function renderAttendance() {
  const a = home.att;
  $('#att').textContent = a.pct === null ? 'No record' : a.pct + '%';
  $('#att').classList.toggle('low', a.pct !== null && a.pct < a.min);
  $('#attBar').style.width = (a.pct || 0) + '%';
  $('#attNote').textContent = a.note;
}

/* ---------- night study: water and sleep checks ---------- */
const nightKey = () => new Date(Date.now() - 5 * 3600000 + 330 * 60000).toISOString().slice(0, 10);
function isLate(bed, now = new Date()) {  // from bedtime until 5 am, also for after-midnight bedtimes
  const [h, m] = bed.split(':').map(Number);
  const since = t => (t - 17 * 60 + 1440) % 1440;   // count the night from 5 pm
  const mins = now.getHours() * 60 + now.getMinutes();
  return since(mins) >= since(h * 60 + m) && since(mins) < since(5 * 60);
}
function renderWellness() {
  const night = document.documentElement.dataset.theme === 'night';
  $('#wellness').hidden = !night;
  if (!night || !home) return;
  const w = home.water;
  const idle = Math.floor((Date.now() - w.at) / 60000), due = idle >= REMIND;
  $('#glasses').textContent = w.n + (w.n === 1 ? ' glass' : ' glasses');
  $('#waterMsg').textContent = due ? 'Time for some water.' : `Next reminder in ${REMIND - idle} min.`;
  $('#waterCard').classList.toggle('alert', due);
  const bed = home.me.bed || '23:00';
  const late = isLate(bed) && home.me.quietDay !== nightKey();
  $('#nowTime').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#sleepMsg').textContent = late
    ? "It's past your bedtime. Studying on? Your choice, but even some sleep helps you remember."
    : isLate(bed) ? 'Reminder off for tonight. Rest when you can.' : "You're still within your study time.";
  $('#keepGoing').hidden = !late;
}
$('#drank').onclick = async () => { home.water = await api('/water', { body: {} }); renderWellness(); };
$('#keepGoing').onclick = async () => {
  await api('/sleep/quiet', { body: {} });
  home.me.quietDay = nightKey();
  renderWellness();
};
$('#bed').onchange = e => { if (e.target.value) patchMe({ bed: e.target.value }); };

/* ---------- tabs ---------- */
function tab(name) {
  $$('[data-page]').forEach(s => s.hidden = s.dataset.page !== name);
  $$('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === name));
  if (name === 'home' || name === 'attendance') refreshHome();
  if (name === 'practice') { if (!guess) nextGuess(); if (!flip) nextFlip(); }
}
$$('[data-tab]').forEach(b => b.onclick = () => tab(b.dataset.tab));

/* ---------- syllabus ---------- */
function buildSyllabusUI() {
  $('#dept').innerHTML = Object.keys(DEPTS).map(d => `<option>${esc(d)}</option>`).join('');
  $('#sems').innerHTML = SEMS.map(n => `<button class="plain" data-syl="${n}" aria-label="Semester ${n}">Sem ${n}</button>`).join('');
  $('#studentSignup').elements.dept.innerHTML = '<option value="">Select your department</option>' +
    Object.keys(DEPTS).map(d => `<option>${esc(d)}</option>`).join('');
  $('#defSem').innerHTML = '<option value="">Not set</option>' + SEMS.map(n => `<option value="${n}">Semester ${n}</option>`).join('');
  $('#dept').onchange = showSyllabus;
  $$('[data-syl]').forEach(b => b.onclick = () => { sylSem = +b.dataset.syl; showSyllabus(); });
}
function showSyllabus() {
  const name = $('#dept').value, dept = DEPTS[name];
  if (!dept) return;
  $$('[data-syl]').forEach(b => b.setAttribute('aria-pressed', b.dataset.syl == sylSem));
  $('#sylPdf').href = dept.url;
  $('#syllabus').innerHTML = dept.sems[sylSem - 1].split(';').map(row => {
    const [code, title, credits] = row.split('|');
    const label = `${title} (${code ? code + ', ' : ''}${credits} credits)`;
    const units = name === 'Computer Science and Engineering' && UNITS[code];
    return units
      ? `<details><summary>${esc(label)}</summary><ol>${units.split('|').map(u => `<li>${esc(u)}</li>`).join('')}</ol></details>`
      : `<p class="subject">${esc(label)}</p>`;
  }).join('');
}

/* ---------- papers ---------- */
function opts(el, values, all) {
  el.innerHTML = (all ? `<option value="">${all}</option>` : '') +
    values.map(v => `<option value="${v}">${typeof v === 'number' ? 'Semester ' + v : v}</option>`).join('');
}
function paperCard(p, admin) {
  return `<article class="card"><h3>${esc(p.subject)}, ${p.year}</h3><p>Semester ${p.sem}, ${esc(p.type)} exam</p>
    <details><summary>View ${p.questions.length} questions</summary><ol>${p.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol></details>
    ${p.hasPdf ? `<a style="color:inherit" href="/api/papers/${p.id}/pdf" target="_blank" rel="noopener">Open PDF</a>` : ''}
    ${admin ? `<button class="plain" data-del="${p.id}">Delete paper</button>` : ''}</article>`;
}
async function loadPapers() {
  try { papersCache = await api('/papers'); } catch { papersCache = []; }
  renderPapers();
  renderTop();
}
function renderPapers() {
  const term = $('#search').value.toLowerCase(), sem = $('#fSem').value, type = $('#fType').value;
  $('#list').innerHTML = papersCache
    .filter(p => (!sem || p.sem == sem) && (!type || p.type === type) &&
      (p.subject + ' ' + p.questions.join(' ')).toLowerCase().includes(term))
    .sort((a, b) => b.year - a.year).map(p => paperCard(p)).join('')
    || '<p>No papers match. Try another search.</p>';
}
async function renderTop() {
  const sem = $('#fSem').value;
  try {
    const data = await api('/practice/top' + (sem ? '?sem=' + sem : ''));
    $('#ready').textContent = data.items.length
      ? `Most repeated questions. You've prepared ${data.done} of ${data.items.length}.`
      : 'No questions for this semester yet.';
    $('#readyBar').style.width = (data.items.length ? (data.done / data.items.length) * 100 : 0) + '%';
    $('#topQ').innerHTML = data.items.map(x => `<label><input type="checkbox" style="width:auto;min-height:0" data-key="${esc(x.key)}" ${x.done ? 'checked' : ''}> ${esc(x.q)} <b>(${esc(x.subject)}, ${x.n}×)</b></label>`).join('');
  } catch { /* leave the list as it is */ }
}
// The papers template is copied in once, so its controls exist from start-up
function mountPapersTemplate() {
  $('[data-page=papers]').append($('#papersTpl').content);
  opts($('#fSem'), SEMS, 'All semesters');
  opts($('#fType'), TYPES, 'All exam types');
  ['#search', '#fSem', '#fType'].forEach(s => $(s).oninput = () => { renderPapers(); renderTop(); });
  $('#topQ').onchange = async e => {
    await api('/practice/ready', { body: { key: e.target.dataset.key, done: e.target.checked } });
    renderTop(); refreshHome();
  };
}

/* ---------- practice ---------- */
const randomOf = list => list[Math.floor(Math.random() * list.length)];
async function nextGuess() {
  $('#guessMsg').textContent = '';
  $('#guessOpts').innerHTML = '';
  guess = await api('/practice/guess').catch(() => ({ empty: true }));
  if (guess.empty) { $('#guessQ').textContent = 'No questions yet.'; return; }
  $('#guessQ').textContent = `"${guess.q}" How many papers asked this?`;
  $('#guessOpts').innerHTML = Array.from({ length: guess.maxOption }, (_, i) => `<button data-n="${i + 1}">${i + 1}</button>`).join('');
}
$('#guessNext').onclick = nextGuess;
$('#guessOpts').onclick = async e => {
  const n = +e.target.dataset.n;
  if (!n || !guess) return;
  const r = await api('/practice/guess', { body: { key: guess.key, n } }).catch(err => ({ error: err.message }));
  if (r.error) { $('#guessMsg').textContent = r.error; return; }
  $('#guessMsg').textContent = r.correct
    ? 'Correct.' + (r.xp ? ' +10 XP' : ' Already counted today.')
    : `Not quite. It was asked in ${r.answer}.`;
  $('#guessOpts').innerHTML = '';
  refreshHome();
};

function nextFlip() {
  flip = counts.length ? randomOf(counts) : null;
  $('#flipBack').hidden = true;
  $('#flipQ').textContent = flip ? flip.q : 'No questions yet.';
  $('#flipBack').textContent = flip ? `${flip.subject}, semester ${flip.sem}. In ${flip.n} paper(s).` : '';
}
$('#flipNext').onclick = nextFlip;
$('#flip').onclick = () => { $('#flipBack').hidden = !$('#flipBack').hidden; };
$('#explain').onclick = () => { if (flip) { tab('ai'); ask('Explain simply how to answer: ' + flip.q); } };

function bossButtons(on) { $('#bossStart').hidden = on; $('#bossYes').hidden = $('#bossNo').hidden = !on; }
function bossDraw() {
  const left = Math.max(0, Math.round((boss.end - Date.now()) / 1000));
  if (!left || boss.i >= boss.list.length) return bossEnd();
  $('#clock').textContent = `${Math.floor(left / 60)}:${pad(left % 60)}`;
  $('#bossQ').textContent = boss.list[boss.i].q;
}
function bossEnd() {
  clearInterval(boss && boss.id);
  bossButtons(false);
  $('#clock').textContent = '';
  $('#bossQ').textContent = `Battle over. You knew ${boss.score} of ${boss.list.length}.`;
}
function resetBoss() {
  if (boss) clearInterval(boss.id);
  boss = null;
  bossButtons(false);
  $('#clock').textContent = '';
  $('#bossQ').textContent = '';
}
$('#bossStart').onclick = () => {
  if (!counts.length) { $('#bossQ').textContent = 'No questions yet.'; return; }
  boss = { list: counts.slice(0, 10), i: 0, score: 0, end: Date.now() + 15 * 60000 };
  bossButtons(true);
  boss.id = setInterval(bossDraw, 1000);
  bossDraw();
};
$('#bossYes').onclick = () => {
  const item = boss.list[boss.i];
  boss.score++; boss.i++;
  bossDraw();
  api('/practice/boss', { body: { key: item.key } }).then(refreshHome).catch(() => {});
};
$('#bossNo').onclick = () => { boss.i++; bossDraw(); };

/* ---------- AI helper (the API key stays on the server) ---------- */
function say(text, who) {
  const d = document.createElement('div');
  d.className = 'msg ' + who;
  d.textContent = text;
  $('#chat').append(d);
  $('#chat').scrollTop = $('#chat').scrollHeight;
  return d;
}
async function ask(text) {
  say(text, 'me');
  const reply = say('Thinking...', 'bot');
  chatHistory.push({ role: 'user', content: text });
  let answer;
  try {
    const r = await api('/chat', { body: { messages: chatHistory.slice(-9) } });
    answer = r.answer;
    chatHistory.push({ role: 'assistant', content: answer });
  } catch (err) {
    chatHistory.pop();
    answer = err.message;
  }
  reply.textContent = answer;
  $('#chat').scrollTop = $('#chat').scrollHeight;
}
$('#askForm').onsubmit = e => {
  e.preventDefault();
  const q = $('#q').value.trim();
  $('#q').value = '';
  if (q) ask(q);
};
$$('[data-ask]').forEach(b => b.onclick = () => ask(b.dataset.ask));

/* ---------- admin desk ---------- */
async function enterAdmin() {
  show('adminView');
  openDesk('attendance');
  loadAdminSummary();
}
async function loadAdminSummary() {
  const s = await api('/admin/summary');
  $('#adminDash').innerHTML = [
    ['Students', s.students],
    ['Average attendance', s.average === null ? 'No record' : s.average + '%'],
    [`Below ${s.min}%`, s.below],
    ['Question papers', s.papers],
  ].map(([label, value]) => `<div>${label}<b>${value}</b></div>`).join('');
}
function openDesk(name) {
  $$('[data-desk]').forEach(s => s.hidden = s.dataset.desk !== name);
  $$('[data-admin]').forEach(b => b.setAttribute('aria-pressed', b.dataset.admin === name));
  if (name === 'attendance') openRoster();
  if (name === 'papers') loadAdminPapers();
}
$$('[data-admin]').forEach(b => b.onclick = () => openDesk(b.dataset.admin));

const todayLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

async function openRoster(preferredClass) {
  const classes = await api('/admin/classes').catch(() => []);
  const current = preferredClass || $('#cls').value;
  $('#cls').innerHTML = classes.map(c => `<option>${esc(c)}</option>`).join('');
  if (classes.includes(current)) $('#cls').value = current;
  $('#date').max = todayLocal();
  $('#date').value ||= todayLocal();
  await drawRoster();
}
async function drawRoster() {
  $('#attStatus').textContent = '';
  if (!$('#cls').value) {
    lastRoster = null;
    $('#markInfo').textContent = 'No students yet. Add them below.';
    $('#roster').innerHTML = '';
    $('#saveAtt').hidden = true;
    loadAdminSummary();
    return;
  }
  lastRoster = await api(`/admin/roster?cls=${encodeURIComponent($('#cls').value)}&date=${$('#date').value}`);
  draft = Object.fromEntries(lastRoster.students.map(s => [s.reg, s.present]));
  renderRoster();
  loadAdminSummary();
}
function renderRoster() {
  const d = lastRoster;
  $('#markInfo').textContent = !d.students.length ? 'No students in this class yet.'
    : d.saved ? 'Already saved for this date. Change and save again to correct it.'
    : 'Not saved for this date yet. Tap a status to change it, then save.';
  $('#saveAtt').hidden = !d.students.length;
  $('#roster').innerHTML = d.students.map(s => {
    const p = draft[s.reg];
    const pct = s.pct === null ? 'No record' : s.pct + '%';
    return `<div class="student"><div><b>${esc(s.name)}</b><br>${esc(s.reg)},
      <span class="${s.pct !== null && s.pct < d.min ? 'low' : ''}">${pct}</span></div>
      <div class="row"><button class="plain" data-mark="${esc(s.reg)}" aria-pressed="${!p}">${p ? 'Present' : 'Absent'}</button>
      <button class="plain" data-remove="${esc(s.reg)}">Remove</button></div></div>`;
  }).join('');
}
$('#cls').onchange = $('#date').onchange = () => drawRoster();
$('#roster').onclick = async e => {
  const { mark, remove } = e.target.dataset;
  if (mark) { draft[mark] = !draft[mark]; $('#attStatus').textContent = ''; renderRoster(); }
  if (remove && confirm('Remove this student and their attendance?')) {
    await api('/admin/students/' + encodeURIComponent(remove), { method: 'DELETE' });
    drawRoster();
  }
};
$('#saveAtt').onclick = async () => {
  try {
    await api('/admin/attendance', { body: { cls: $('#cls').value, date: $('#date').value, marks: draft } });
    await drawRoster();                       // refreshes the roster and clears the status line first
    $('#attStatus').textContent = 'Attendance saved.';
  } catch (err) { $('#attStatus').textContent = err.message; }
};
$('#addStudent').onsubmit = async e => {
  e.preventDefault();
  const f = e.target.elements;
  const cls = f.cls.value.trim();
  try {
    const r = await api('/admin/students', { body: { cls, list: f.list.value } });
    f.list.value = '';
    $('#addStatus').textContent = `Added ${r.added}. Skipped ${r.skipped} (already listed or missing a name).`;
    openRoster(cls);
  } catch (err) { $('#addStatus').textContent = err.message; }
};

async function loadAdminPapers() {
  papersCache = await api('/papers').catch(() => []);
  $('#adminList').innerHTML = `<div class="stack" style="margin-top:12px">${papersCache.map(p => paperCard(p, true)).join('')}</div>`;
}
$('#add').onsubmit = async e => {
  e.preventDefault();
  const form = e.target;
  $('#status').textContent = 'Saving...';
  try {
    await api('/admin/papers', { form: new FormData(form) });
    form.reset();
    $('#status').textContent = 'Paper added.';
    loadAdminPapers();
    loadAdminSummary();
  } catch (err) { $('#status').textContent = err.message; }
};
$('#adminList').onclick = async e => {
  const id = e.target.dataset.del;
  if (id && confirm('Delete this paper and its PDF?')) {
    await api('/admin/papers/' + id, { method: 'DELETE' });
    loadAdminPapers();
    loadAdminSummary();
  }
};

/* ---------- settings and contact ---------- */
async function loadContact() {
  const c = await api('/contact').catch(() => ({}));
  $('#contact').textContent = [c.team, c.email, c.phone].filter(Boolean).join(' · ') || 'Team contact details coming soon.';
}

/* ---------- start-up ---------- */
async function init() {
  setLook(savedLook());
  setBigText(localStorage.getItem('pyqBig') === '1');
  opts($('#add').elements.sem, SEMS);
  opts($('#add').elements.type, TYPES);
  mountPapersTemplate();
  renderAuth();
  loadContact();
  try {
    const [syl] = await Promise.all([api('/syllabus')]);
    DEPTS = syl.depts; UNITS = syl.units;
  } catch { DEPTS = {}; UNITS = {}; }
  buildSyllabusUI();
  $('#fSem').value = '';

  try {
    const { user } = await api('/me');
    await enter(user);
  } catch {
    show('homeView');
  }
}
init();
})();
