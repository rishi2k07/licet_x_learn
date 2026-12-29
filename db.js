// SQLite storage for LICET PYQ Vault. One file, no separate database server.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'pyq.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  reg         TEXT NOT NULL UNIQUE,          -- register number (students) or 'ADMIN:<USERNAME>'
  name        TEXT NOT NULL,
  dept        TEXT,
  pass_hash   TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','admin')),
  listed      INTEGER NOT NULL DEFAULT 0,    -- show name + visit time to other students
  hide        INTEGER NOT NULL DEFAULT 0,    -- show as "Private student" on the leaderboard
  goal        INTEGER NOT NULL DEFAULT 2,    -- daily study goal, hours
  sem         INTEGER,                       -- default semester
  exam        TEXT,                          -- exam date YYYY-MM-DD
  bed         TEXT,                          -- bedtime HH:MM
  quiet_day   TEXT,                          -- night reminder muted for this night
  xp          INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS study_days (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  seconds  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS active_timers (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS water (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  n        INTEGER NOT NULL DEFAULT 0,
  at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ready (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key      TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS xp_awards (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  award_key  TEXT NOT NULL,                  -- day + game + question, so each counts once a day
  PRIMARY KEY (user_id, award_key)
);

CREATE TABLE IF NOT EXISTS roster (
  reg   TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  cls   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance (
  reg      TEXT NOT NULL REFERENCES roster(reg) ON DELETE CASCADE,
  date     TEXT NOT NULL,
  present  INTEGER NOT NULL,
  PRIMARY KEY (reg, date)
);

CREATE TABLE IF NOT EXISTS papers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  subject     TEXT NOT NULL,
  sem         INTEGER NOT NULL,
  type        TEXT NOT NULL,
  year        INTEGER NOT NULL,
  questions   TEXT NOT NULL,                 -- JSON array of strings
  pdf_file    TEXT,                          -- file name inside UPLOAD_DIR
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visits (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name  TEXT NOT NULL,
  dept  TEXT,
  at    INTEGER NOT NULL
);
`);

// Optional sample data for trying the site out. Off by default so a real
// college deployment starts empty. Enable with SEED_DEMO=1.
function seedDemo() {
  if (process.env.SEED_DEMO !== '1') return;
  const hasPapers = db.prepare('SELECT COUNT(*) n FROM papers').get().n;
  if (!hasPapers) {
    const add = db.prepare(`INSERT INTO papers (subject,sem,type,year,questions,created_at) VALUES (?,?,?,?,?,?)`);
    const now = Date.now();
    [
      ['Programming in C', 2, 'Semester', 2024, ['Explain the storage classes in C.', 'Write a program to reverse a string.', 'Differentiate call by value and call by reference.']],
      ['Programming in C', 2, 'Semester', 2025, ['Explain the storage classes in C.', 'What is a pointer? Give an example.', 'Differentiate call by value and call by reference.']],
      ['Programming in C', 2, 'Internal', 2025, ['Explain the storage classes in C.', 'Write a program to find a factorial.']],
      ['Data Structures', 2, 'Semester', 2025, ['Implement a stack using an array.', 'Explain binary search tree insertion.']],
      ['Data Structures', 2, 'Full year', 2024, ['Implement a stack using an array.', 'Compare BFS and DFS.']],
    ].forEach(([s, sem, t, y, q]) => add.run(s, sem, t, y, JSON.stringify(q), now));
  }
  const hasRoster = db.prepare('SELECT COUNT(*) n FROM roster').get().n;
  if (!hasRoster) {
    db.prepare('INSERT INTO roster (reg,name,cls) VALUES (?,?,?)').run('DEMO01', 'Sample student one', 'CSE - B');
    db.prepare('INSERT INTO roster (reg,name,cls) VALUES (?,?,?)').run('DEMO02', 'Sample student two', 'CSE - B');
  }
}
seedDemo();

module.exports = db;
