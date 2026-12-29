# LICET PYQ Vault

A working website for LICET students: previous-year question papers with repeated-question
analysis, study-time tracking with streaks and XP, practice games, the syllabus, attendance,
and an AI study helper. Admins mark attendance and upload papers from an admin desk.

It is an unofficial student resource. It is not a LICET system.

## What is in the project

| Path | Purpose |
|---|---|
| `server.js` | Web server and JSON API (accounts, sessions, papers, attendance, AI helper) |
| `db.js` | SQLite database schema, stored in `data/pyq.db` |
| `syllabus.js` | Regulation 2024 syllabus for each department (from the prototype) |
| `public/index.html` | The page (layout and styles from the prototype) |
| `public/app.js` | Browser logic, talks to the API |
| `test/browser-smoke.js` | End-to-end test: runs the real page against a fresh server |
| `.env.example` | Settings you can change |

## Run it on your computer

You need Node.js 18 or newer.

```bash
npm install
cp .env.example .env        # then edit ADMIN_PASSWORD at least
npm start                   # open http://localhost:3000
```

On first start, an admin account is created from `ADMIN_USER` and `ADMIN_PASSWORD`.
Sign in with the **Admin** option on the login screen.

To try the site with sample papers and two sample students, set `SEED_DEMO=1` before the first start.

Run the tests with `npm test`. They start a separate server on a temporary database.

## How the main features work

**Students** sign up once with their name, register number, department and a password. After
that they log in with the register number. Attendance appears only for the register number the
admin has entered, so a student cannot see anyone else's record. Students choose whether to
share their name and visit time on the "recent visitors" list, and whether to show on the
leaderboard under their name or as "Private student".

**Admins** add students by class (one line each: `register number, name`), mark attendance for a
class and date (past dates only), and add papers with questions and an optional PDF. A PDF must
really be a PDF, and is limited to 15 MB.

**AI helper** runs on the server, so the API key is never sent to the browser. It answers
student questions and knows the list of repeated questions. Each student gets 30 questions per
hour. Without a key, the helper still answers with the repeated-question list.

## Deploying for students

The site needs a server that keeps running (Node.js), not static hosting such as GitHub Pages or
Netlify. Good options are Render, Railway, or a college or cloud VPS.

1. Set the environment variables from `.env.example` in your host's dashboard. Set
   `ADMIN_PASSWORD` to a strong password, and `ANTHROPIC_API_KEY` if you want the AI helper.
2. Set `COOKIE_SECURE=1` once the site is served over HTTPS (all of the hosts above do this).
3. Keep `data/` and `uploads/` on persistent storage (a disk or volume). Without it, accounts,
   attendance and PDFs are lost on every redeploy.
4. Back up `data/pyq.db` and the `uploads/` folder regularly.

## Security notes

- Passwords are stored as bcrypt hashes. Login attempts are limited to 8 failures per register
  number every 15 minutes.
- Session cookies are HTTP-only. Students and admins are checked on the server for every
  request. The browser never decides who can see what.
- Papers' PDFs are only sent to logged-in users.
- Change the default admin password before going live. The server prints a warning if you don't.

## Known limits (worth deciding before launch)

- **Identity is not verified.** Anyone can sign up with any register number. Admins should check
  attendance records against the college's list, and the college may want sign-up tied to its
  student email or ID system.
- **No password reset.** An admin can remove a student, but there is no self-service reset yet.
- **One admin role.** All admins have the same powers. Add separate roles if needed.
- **Official data.** Papers, attendance and the syllabus must be entered or imported by the
  college. The sample data is off by default.
- Put a logo or campus photo at `public/campus1.jpg` if you have one. The page works without it.
