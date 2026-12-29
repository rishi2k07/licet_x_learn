require('dotenv').config();   // loads .env if present; must run before ./db
// LICET PYQ Vault server.
// Serves the website in ./public and the JSON API under /api.
// Run:  npm start   (see README.md for configuration)
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { DEPTS, UNITS } = require('./syllabus');

const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const AI_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';   // set to 1 when served over HTTPS
const MIN_ATTENDANCE = 75;          // change if the college uses another limit
const SESSION_MS = 30 * 864e5;      // stay logged in for 30 days
const IST_OFFSET = 330 * 60000;     // day boundaries follow Indian Standard Time
const MAX_TIMER_SECONDS = 4 * 3600; // cap forgotten timers

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- helpers ---------- */
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dayKey = ts => new Date(ts + IST_OFFSET).toISOString().slice(0, 10);
const todayKey = () => dayKey(Date.now());
const daysFromNow = dateStr => Math.round((Date.parse(dateStr) - Date.parse(todayKey())) / 864e5);
const normQ = q => q.toLowerCase().replace(/[^a-z0-9]/g, '');
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

/* ---------- auth ---------- */
const sessionUser = db.prepare(
  'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?');

function requireUser(req, res, next) {
  const token = readCookie(req, 'sid');
  const user = token && sessionUser.get(token, Date.now());
  if (!user) return res.status(401).json({ error: 'Please log in.' });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  requireUser(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only.' });
    next();
  });
}
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, Date.now() + SESSION_MS);
  res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE, maxAge: SESSION_MS, path: '/' });
}

// Simple brute-force protection: 8 failed logins per identifier per 15 minutes
const failures = new Map();
function tooManyFailures(key) {
  const f = failures.get(key);
  return f && f.reset > Date.now() && f.n >= 8;
}
function recordFailure(key) {
  const f = failures.get(key);
  if (!f || f.reset <= Date.now()) failures.set(key, { n: 1, reset: Date.now() + 15 * 60000 });
  else f.n++;
}

const publicUser = u => ({ name: u.name, reg: u.role === 'admin' ? u.reg.replace(/^ADMIN:/, '') : u.reg, role: u.role, dept: u.dept });
const insertVisit = db.prepare('INSERT INTO visits (user_id, name, dept, at) VALUES (?,?,?,?)');
// Only students who currently share their name appear, so turning sharing off hides past visits too
const recentVisitors = db.prepare(`SELECT v.name, v.dept, v.at FROM visits v JOIN users u ON u.id = v.user_id
  WHERE u.listed = 1 AND u.hide = 0 ORDER BY v.at DESC LIMIT 10`);

app.post('/api/auth/signup', wrap(async (req, res) => {
  const name = clip(req.body.name, 80);
  const reg = clip(req.body.reg, 30).toUpperCase();
  const dept = clip(req.body.dept, 100);
  const pass = String(req.body.pass || '');
  const listed = req.body.listed ? 1 : 0;
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.' });
  if (!/^[A-Z0-9]{3,30}$/.test(reg)) return res.status(400).json({ error: 'Register number should use letters and digits only.' });
  if (!DEPTS[dept]) return res.status(400).json({ error: 'Please choose your department.' });
  if (pass.length < 6 || pass.length > 200) return res.status(400).json({ error: 'Password must be 6 or more characters.' });
  if (db.prepare('SELECT 1 FROM users WHERE reg = ?').get(reg)) return res.status(409).json({ error: 'An account with this register number already exists. Try logging in.' });

  const hash = await bcrypt.hash(pass, 10);
  const info = db.prepare(`INSERT INTO users (reg, name, dept, pass_hash, listed, created_at) VALUES (?,?,?,?,?,?)`)
    .run(reg, name, dept, hash, listed, Date.now());
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  startSession(res, user.id);
  if (user.listed && !user.hide) insertVisit.run(user.id, user.name, user.dept, Date.now());
  res.status(201).json({ user: publicUser(user) });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const reg = clip(req.body.reg, 30).toUpperCase();
  const pass = String(req.body.pass || '');
  const key = 'student:' + reg;
  if (tooManyFailures(key)) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
  const user = db.prepare("SELECT * FROM users WHERE reg = ? AND role = 'student'").get(reg);
  if (!user || !(await bcrypt.compare(pass, user.pass_hash))) {
    recordFailure(key);
    return res.status(401).json({ error: 'Wrong register number or password.' });
  }
  failures.delete(key);
  startSession(res, user.id);
  if (user.listed && !user.hide) insertVisit.run(user.id, user.name, user.dept, Date.now());
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/admin', wrap(async (req, res) => {
  const username = clip(req.body.user, 60).toUpperCase();
  const pass = String(req.body.pass || '');
  const key = 'admin:' + username;
  if (tooManyFailures(key)) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
  const user = db.prepare("SELECT * FROM users WHERE reg = ? AND role = 'admin'").get('ADMIN:' + username);
  if (!user || !(await bcrypt.compare(pass, user.pass_hash))) {
    recordFailure(key);
    return res.status(401).json({ error: 'Wrong admin username or password.' });
  }
  failures.delete(key);
  startSession(res, user.id);
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', (req, res) => {
  const token = readCookie(req, 'sid');
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

/* ---------- study, streak, XP, wellness ---------- */
const getUser = db.prepare('SELECT * FROM users WHERE id = ?');
const getTimer = db.prepare('SELECT started_at FROM active_timers WHERE user_id = ?');

function attendanceFor(reg) {
  const r = db.prepare('SELECT COUNT(*) AS held, COALESCE(SUM(present),0) AS came FROM attendance WHERE reg = ?').get(reg);
  const held = r.held, came = r.came;
  const pct = held ? (came / held) * 100 : null;
  const last = db.prepare('SELECT MAX(date) AS d FROM attendance WHERE reg = ?').get(reg).d;
  let note;
  if (pct === null) note = "Your attendance hasn't been added yet. Ask your class admin.";
  else {
    const need = Math.ceil((MIN_ATTENDANCE * held - 100 * came) / (100 - MIN_ATTENDANCE));
    const spare = Math.floor((100 * came - MIN_ATTENDANCE * held) / MIN_ATTENDANCE);
    note = `Present ${came} of ${held} days. ` + (pct < MIN_ATTENDANCE
      ? `Attend the next ${need} days to reach ${MIN_ATTENDANCE}%.`
      : `You can miss ${spare} more days and stay at ${MIN_ATTENDANCE}% or above.`) + ` Updated ${last}.`;
  }
  return { pct: pct === null ? null : Math.floor(pct * 10) / 10, held, came, min: MIN_ATTENDANCE, note };
}

function homePayload(u) {
  const now = Date.now(), today = todayKey();
  const days = Object.fromEntries(db.prepare('SELECT day, seconds FROM study_days WHERE user_id = ?').all(u.id).map(r => [r.day, r.seconds]));
  const timer = getTimer.get(u.id);
  const running = timer ? Math.min((now - timer.started_at) / 1000, MAX_TIMER_SECONDS) : 0;
  const timerDay = timer ? dayKey(timer.started_at) : null;
  const secondsOn = k => (days[k] || 0) + (timerDay === k ? running : 0);
  const studiedOn = k => secondsOn(k) >= 60;

  let streak = 0;
  for (let i = studiedOn(today) ? 0 : 1; studiedOn(dayKey(now - i * 864e5)); i++) streak++;

  const last7 = [6, 5, 4, 3, 2, 1, 0].map(i => {
    const day = dayKey(now - i * 864e5);
    return { day, seconds: secondsOn(day), studied: studiedOn(day) };
  });
  const allSeconds = Object.values(days).reduce((a, b) => a + b, 0) + running;

  const w = db.prepare('SELECT day, n, at FROM water WHERE user_id = ?').get(u.id);
  const water = w && w.day === today ? { n: w.n, at: w.at } : { n: 0, at: now };

  const top = repeatedCounts().slice(0, 5);
  const doneKeys = new Set(db.prepare('SELECT key FROM ready WHERE user_id = ?').all(u.id).map(r => r.key));
  const readyDone = top.filter(x => doneKeys.has(x.key)).length;

  const board = db.prepare("SELECT name, hide, xp FROM users WHERE role = 'student' ORDER BY xp DESC LIMIT 5").all()
    .map(s => ({ name: s.hide ? 'Private student' : s.name, xp: s.xp }));
  const visitors = recentVisitors.all();

  return {
    me: {
      name: u.name, reg: u.reg, dept: u.dept, goal: u.goal, sem: u.sem, exam: u.exam, bed: u.bed,
      listed: !!u.listed, hide: !!u.hide, quietDay: u.quiet_day,
    },
    today,
    daysToExam: u.exam ? daysFromNow(u.exam) : null,
    study: {
      todaySeconds: secondsOn(today), allSeconds, weekSeconds: last7.reduce((t, d) => t + d.seconds, 0),
      last7, streak, running: !!timer, startedAt: timer ? timer.started_at : null,
    },
    water,
    xp: { total: u.xp, level: Math.floor(u.xp / 400) + 1, inLevel: u.xp % 400 },
    ready: { done: readyDone, total: top.length },
    att: attendanceFor(u.reg),
    board,
    visitors,
  };
}

app.get('/api/home', requireUser, (req, res) => res.json(homePayload(getUser.get(req.user.id))));

app.patch('/api/me', requireUser, (req, res) => {
  const b = req.body, u = req.user, updates = {};
  if (b.goal !== undefined) { const g = +b.goal; if (![1, 2, 3, 4].includes(g)) return res.status(400).json({ error: 'Goal must be 1 to 4 hours.' }); updates.goal = g; }
  if (b.sem !== undefined) { const s = b.sem === '' || b.sem === null ? null : +b.sem; if (s !== null && !(s >= 1 && s <= 8)) return res.status(400).json({ error: 'Semester must be 1 to 8.' }); updates.sem = s; }
  if (b.exam !== undefined) { if (b.exam && !isDate(b.exam)) return res.status(400).json({ error: 'Pick a valid date.' }); updates.exam = b.exam || null; }
  if (b.bed !== undefined) { if (b.bed && !/^\d{2}:\d{2}$/.test(b.bed)) return res.status(400).json({ error: 'Pick a valid time.' }); updates.bed = b.bed || null; }
  if (b.hide !== undefined) updates.hide = b.hide ? 1 : 0;
  if (b.listed !== undefined) updates.listed = b.listed ? 1 : 0;
  if (b.dept !== undefined) { if (!DEPTS[b.dept]) return res.status(400).json({ error: 'Unknown department.' }); updates.dept = b.dept; }
  const keys = Object.keys(updates);
  if (keys.length) {
    db.prepare(`UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => updates[k]), u.id);
  }
  res.json(homePayload(getUser.get(u.id)));
});

app.post('/api/study/toggle', requireUser, (req, res) => {
  const now = Date.now(), uid = req.user.id, timer = getTimer.get(uid);
  if (!timer) {
    db.prepare('INSERT INTO active_timers (user_id, started_at) VALUES (?,?)').run(uid, now);
  } else {
    const secs = Math.min((now - timer.started_at) / 1000, MAX_TIMER_SECONDS);
    db.prepare(`INSERT INTO study_days (user_id, day, seconds) VALUES (?,?,?)
                ON CONFLICT(user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds`)
      .run(uid, dayKey(timer.started_at), secs);
    db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?').run(Math.floor(secs / 60), uid);
    db.prepare('DELETE FROM active_timers WHERE user_id = ?').run(uid);
  }
  res.json(homePayload(getUser.get(uid)));
});

app.post('/api/water', requireUser, (req, res) => {
  const today = todayKey(), now = Date.now(), uid = req.user.id;
  const w = db.prepare('SELECT day, n FROM water WHERE user_id = ?').get(uid);
  const n = w && w.day === today ? w.n + 1 : 1;
  db.prepare(`INSERT INTO water (user_id, day, n, at) VALUES (?,?,?,?)
              ON CONFLICT(user_id) DO UPDATE SET day = excluded.day, n = excluded.n, at = excluded.at`)
    .run(uid, today, n, now);
  res.json({ n, at: now });
});

app.post('/api/sleep/quiet', requireUser, (req, res) => {
  // a night runs until 5 am, so the mute applies to the night that started yesterday
  db.prepare('UPDATE users SET quiet_day = ? WHERE id = ?').run(dayKey(Date.now() - 5 * 3600000), req.user.id);
  res.json({ ok: true });
});

app.get('/api/visitors', requireUser, (req, res) => {
  res.json(recentVisitors.all());
});

/* ---------- syllabus and contact (public) ---------- */
app.get('/api/syllabus', (req, res) => res.json({ depts: DEPTS, units: UNITS }));
app.get('/api/contact', (req, res) => res.json({
  team: process.env.CONTACT_TEAM || '', email: process.env.CONTACT_EMAIL || '', phone: process.env.CONTACT_PHONE || '',
}));

/* ---------- papers and practice ---------- */
function rowToPaper(r) {
  return { id: r.id, subject: r.subject, sem: r.sem, type: r.type, year: r.year,
           questions: JSON.parse(r.questions), hasPdf: !!r.pdf_file };
}
function papers() { return db.prepare('SELECT * FROM papers ORDER BY year DESC, id DESC').all().map(rowToPaper); }

// Questions counted once per paper, grouped by subject and normalised text
function repeatedCounts(sem) {
  const map = new Map();
  for (const p of papers()) {
    if (sem && p.sem !== sem) continue;
    const seen = new Set();
    for (const q of p.questions) {
      const key = p.subject + '|' + normQ(q);
      if (!key.endsWith('|') && !seen.has(key)) {
        seen.add(key);
        const h = map.get(key) || { key, q, subject: p.subject, sem: p.sem, n: 0 };
        h.n++;
        map.set(key, h);
      }
    }
  }
  return [...map.values()].sort((a, b) => b.n - a.n);
}

app.get('/api/papers', requireUser, (req, res) => res.json(papers()));

app.get('/api/papers/:id/pdf', requireUser, (req, res) => {
  const r = db.prepare('SELECT pdf_file, subject, year FROM papers WHERE id = ?').get(req.params.id);
  if (!r || !r.pdf_file) return res.status(404).json({ error: 'No PDF for this paper.' });
  res.sendFile(path.join(UPLOAD_DIR, path.basename(r.pdf_file)), { headers: { 'Content-Type': 'application/pdf' } }, err => {
    if (err && !res.headersSent) res.status(404).json({ error: 'The PDF file is missing.' });
  });
});

app.get('/api/practice/top', requireUser, (req, res) => {
  const sem = +req.query.sem || null;
  const done = new Set(db.prepare('SELECT key FROM ready WHERE user_id = ?').all(req.user.id).map(r => r.key));
  const items = repeatedCounts(sem).slice(0, 5).map(x => ({ ...x, done: done.has(x.key) }));
  res.json({ items, done: items.filter(x => x.done).length });
});

app.post('/api/practice/ready', requireUser, (req, res) => {
  const key = clip(req.body.key, 300);
  if (!key) return res.status(400).json({ error: 'Missing question.' });
  if (req.body.done) db.prepare('INSERT OR IGNORE INTO ready (user_id, key) VALUES (?,?)').run(req.user.id, key);
  else db.prepare('DELETE FROM ready WHERE user_id = ? AND key = ?').run(req.user.id, key);
  res.json({ ok: true });
});

app.get('/api/practice/counts', requireUser, (req, res) => res.json(repeatedCounts().slice(0, 60)));

// Guess game: a random repeated question. The server keeps the answer.
app.get('/api/practice/guess', requireUser, (req, res) => {
  const list = repeatedCounts();
  if (!list.length) return res.json({ empty: true });
  const g = list[Math.floor(Math.random() * list.length)];
  res.json({ key: g.key, q: g.q, subject: g.subject, sem: g.sem, maxOption: Math.max(3, g.n) });
});

const award = db.prepare('INSERT OR IGNORE INTO xp_awards (user_id, award_key) VALUES (?,?)');
const addXp = db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?');
function grantXp(uid, awardKey, points) {
  const dayKeyed = todayKey() + '|' + awardKey;
  const info = award.run(uid, dayKeyed);
  if (info.changes) addXp.run(points, uid);
  return info.changes === 1;
}

app.post('/api/practice/guess', requireUser, (req, res) => {
  const key = clip(req.body.key, 300), n = +req.body.n;
  const item = repeatedCounts().find(x => x.key === key);
  if (!item) return res.status(404).json({ error: 'Question not found.' });
  const correct = n === item.n;
  const got = correct && grantXp(req.user.id, 'guess|' + key, 10);
  res.json({ correct, answer: item.n, xp: got ? 10 : 0 });
});

app.post('/api/practice/boss', requireUser, (req, res) => {
  const key = clip(req.body.key, 300);
  if (!repeatedCounts().some(x => x.key === key)) return res.status(404).json({ error: 'Question not found.' });
  res.json({ xp: grantXp(req.user.id, 'boss|' + key, 5) ? 5 : 0 });
});

/* ---------- AI helper ---------- */
const aiUsage = new Map();   // user id -> { n, reset }
const SYSTEM = `You are the study helper inside LICET PYQ Vault, an unofficial resource for LICET students.
Help with: how to study, explaining topics from the student's subjects, planning revision, and pointing to questions that repeat in previous-year papers.
Keep answers short and clear, use steps or a short list when it helps, and say when you are not sure.
You cannot see attendance or marks. For those, tell the student to ask their class admin.
Do not claim to be an official college system.`;

app.post('/api/chat', requireUser, wrap(async (req, res) => {
  const now = Date.now(), u = aiUsage.get(req.user.id) || { n: 0, reset: now + 3600000 };
  if (u.reset <= now) { u.n = 0; u.reset = now + 3600000; }
  if (u.n >= 30) return res.status(429).json({ error: 'You have used all your questions for this hour. Try again later.' });
  u.n++; aiUsage.set(req.user.id, u);

  const msgs = (Array.isArray(req.body.messages) ? req.body.messages : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-9).map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Send a question first.' });

  const repeated = repeatedCounts().filter(x => x.n > 1).slice(0, 15);
  const repeatList = repeated.map(x => `- ${x.q} (${x.subject}, asked in ${x.n} papers)`).join('\n') || '- none yet';

  if (!process.env.ANTHROPIC_API_KEY) {
    const last = msgs[msgs.length - 1].content;
    const answer = /repeat/i.test(last) && repeated.length
      ? 'The AI helper is not set up yet. These questions repeat most often:\n' + repeated.slice(0, 5).map(x => `${x.q} (${x.n} papers, ${x.subject})`).join('\n')
      : 'The AI helper is not set up yet. Meanwhile, open Papers and start with "Study these first".';
    return res.json({ answer, offline: true });
  }

  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: AI_MODEL, max_tokens: 700,
        system: SYSTEM + `\n\nQuestions that repeat in previous-year papers:\n${repeatList}`,
        messages: msgs,
      }),
    });
  } catch { return res.status(502).json({ error: 'The AI helper could not be reached. Try again.' }); }
  if (!r.ok) return res.status(502).json({ error: 'The AI helper is busy right now. Try again shortly.' });
  const data = await r.json();
  const answer = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  res.json({ answer: answer || 'Sorry, I could not write an answer. Please ask again.' });
}));

/* ---------- admin ---------- */
app.get('/api/admin/summary', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT reg FROM roster').all();
  const att = Object.fromEntries(rows.map(r => [r.reg, attendanceFor(r.reg).pct]));
  const pcts = Object.values(att).filter(p => p !== null);
  res.json({
    students: rows.length,
    average: pcts.length ? Math.floor((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10 : null,
    below: pcts.filter(p => p < MIN_ATTENDANCE).length,
    papers: db.prepare('SELECT COUNT(*) n FROM papers').get().n,
    min: MIN_ATTENDANCE,
  });
});

app.get('/api/admin/classes', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT DISTINCT cls FROM roster ORDER BY cls').all().map(r => r.cls));
});

app.get('/api/admin/roster', requireAdmin, (req, res) => {
  const cls = clip(req.query.cls, 60), date = isDate(req.query.date) ? req.query.date : todayKey();
  const rows = db.prepare('SELECT reg, name FROM roster WHERE cls = ? ORDER BY reg').all(cls);
  const marks = Object.fromEntries(db.prepare('SELECT reg, present FROM attendance WHERE date = ?').all(date).map(m => [m.reg, m.present]));
  const students = rows.map(s => ({
    reg: s.reg, name: s.name, pct: attendanceFor(s.reg).pct,
    present: s.reg in marks ? !!marks[s.reg] : true,   // unmarked students default to present
    marked: s.reg in marks,
  }));
  res.json({ date, students, saved: rows.length > 0 && rows.every(r => r.reg in marks), min: MIN_ATTENDANCE });
});

app.post('/api/admin/attendance', requireAdmin, (req, res) => {
  const { cls, date, marks } = req.body;
  if (!isDate(date) || date > todayKey()) return res.status(400).json({ error: 'Pick today or an earlier date.' });
  if (!marks || typeof marks !== 'object') return res.status(400).json({ error: 'No attendance sent.' });
  const inClass = new Set(db.prepare('SELECT reg FROM roster WHERE cls = ?').all(clip(cls, 60)).map(r => r.reg));
  const upsert = db.prepare(`INSERT INTO attendance (reg, date, present) VALUES (?,?,?)
                             ON CONFLICT(reg, date) DO UPDATE SET present = excluded.present`);
  let saved = 0;
  db.transaction(() => {
    for (const [reg, present] of Object.entries(marks)) {
      if (!inClass.has(reg)) continue;
      upsert.run(reg, date, present ? 1 : 0); saved++;
    }
  })();
  res.json({ saved });
});

app.post('/api/admin/students', requireAdmin, (req, res) => {
  const cls = clip(req.body.cls, 60);
  if (!cls) return res.status(400).json({ error: 'Enter a class name.' });
  const lines = String(req.body.list || '').split('\n').map(l => l.trim()).filter(Boolean);
  const exists = db.prepare('SELECT 1 FROM roster WHERE reg = ?');
  const add = db.prepare('INSERT INTO roster (reg, name, cls) VALUES (?,?,?)');
  let added = 0, skipped = 0;
  db.transaction(() => {
    for (const line of lines) {
      const [reg, ...rest] = line.split(',');
      const key = clip(reg, 30).toUpperCase(), name = clip(rest.join(','), 80);
      if (!key || !name || !/^[A-Z0-9]+$/.test(key) || exists.get(key)) { skipped++; continue; }
      add.run(key, name, cls); added++;
    }
  })();
  res.json({ added, skipped });
});

app.delete('/api/admin/students/:reg', requireAdmin, (req, res) => {
  const reg = req.params.reg.toUpperCase();
  db.transaction(() => {
    db.prepare('DELETE FROM attendance WHERE reg = ?').run(reg);
    db.prepare('DELETE FROM roster WHERE reg = ?').run(reg);
  })();
  res.json({ ok: true });
});

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + '.pdf'),
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') return cb(null, true);
    const err = new Error('Only PDF files can be uploaded.');
    err.status = 400;
    cb(err);
  },
});

app.post('/api/admin/papers', requireAdmin, upload.single('pdf'), (req, res) => {
  const discard = () => { if (req.file) fs.unlink(req.file.path, () => {}); };
  const b = req.body;
  const subject = clip(b.subject, 120);
  const sem = +b.sem, year = +b.year, type = clip(b.type, 30);
  const questions = String(b.questions || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 200);
  if (!subject) { discard(); return res.status(400).json({ error: 'Enter the subject.' }); }
  if (!(sem >= 1 && sem <= 8)) { discard(); return res.status(400).json({ error: 'Pick a semester.' }); }
  if (!['Internal', 'Semester', 'Full year'].includes(type)) { discard(); return res.status(400).json({ error: 'Pick an exam type.' }); }
  if (!(year >= 2000 && year <= 2100)) { discard(); return res.status(400).json({ error: 'Enter a year between 2000 and 2100.' }); }
  if (!questions.length) { discard(); return res.status(400).json({ error: 'Type at least one question.' }); }
  if (req.file) {   // check the file really is a PDF
    const head = Buffer.alloc(5);
    const fd = fs.openSync(req.file.path, 'r'); fs.readSync(fd, head, 0, 5, 0); fs.closeSync(fd);
    if (head.toString() !== '%PDF-') { discard(); return res.status(400).json({ error: 'That file is not a valid PDF.' }); }
  }
  const info = db.prepare(`INSERT INTO papers (subject, sem, type, year, questions, pdf_file, created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(subject, sem, type, year, JSON.stringify(questions), req.file ? req.file.filename : null, Date.now());
  res.status(201).json({ id: info.lastInsertRowid });
});

app.delete('/api/admin/papers/:id', requireAdmin, (req, res) => {
  const r = db.prepare('SELECT pdf_file FROM papers WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Paper not found.' });
  db.prepare('DELETE FROM papers WHERE id = ?').run(req.params.id);
  if (r.pdf_file) fs.unlink(path.join(UPLOAD_DIR, path.basename(r.pdf_file)), () => {});
  res.json({ ok: true });
});

/* ---------- errors and start-up ---------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The PDF is larger than 15 MB.' : 'Upload failed.' });
  }
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

function ensureAdmin() {
  const count = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n;
  if (count) return;
  const username = (process.env.ADMIN_USER || 'admin').toUpperCase();
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  if (!process.env.ADMIN_PASSWORD) console.warn('WARNING: no ADMIN_PASSWORD set. Using the default "admin123". Change it before going live.');
  db.prepare("INSERT INTO users (reg, name, pass_hash, role, created_at) VALUES (?,?,?, 'admin', ?)")
    .run('ADMIN:' + username, 'Administrator', bcrypt.hashSync(password, 10), Date.now());
  console.log(`Admin account "${username.toLowerCase()}" created.`);
}

if (require.main === module) {
  ensureAdmin();
  app.listen(PORT, () => console.log(`LICET PYQ Vault running on http://localhost:${PORT}`));
}

module.exports = { app, ensureAdmin, repeatedCounts, normQ, MIN_ATTENDANCE };
