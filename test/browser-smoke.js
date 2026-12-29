// End-to-end smoke test: starts the server on a fresh database, then runs the real
// index.html + app.js in jsdom and clicks through student and admin screens.
// Run with:  npm test   (needs devDependency jsdom: npm install --save-dev jsdom@24)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const PORT = 3999, BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pyq-test-'));
const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: { ...process.env, PORT, DATA_DIR: path.join(tmp, 'data'), UPLOAD_DIR: path.join(tmp, 'up'),
         SEED_DEMO: '1', ADMIN_PASSWORD: 'test-admin-pass' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let failures = 0;
const check = (label, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + label); if (!ok) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/contact'); return; } catch { await sleep(100); }
  }
  throw new Error('Server did not start');
}

(async () => {
  await waitForServer();
  const reg = 'T' + Math.floor(10000000 + Math.random() * 89999999);   // unique each run
  let cookie = '';
  const fetchShim = async (p, init = {}) => {
    const headers = Object.assign({}, init.headers || {}, cookie ? { cookie } : {});
    const res = await fetch(BASE + p, { ...init, headers, redirect: 'manual' });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return res;
  };
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('<script src="/app.js" defer></script>', () => `<script>${fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')}</script>`);
  const jsErrors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => jsErrors.push(String(e.message || e)));
  const dom = new JSDOM(html, { url: BASE + '/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) { win.fetch = (...a) => fetchShim(...a); } });
  const w = dom.window;
  const $ = s => w.document.querySelector(s);
  const $$ = s => [...w.document.querySelectorAll(s)];
  const submit = f => f.dispatchEvent(new w.Event('submit', { cancelable: true }));
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

  await sleep(400);
  check('home page shows', !$('#homeView').hidden);

  // sign up
  click($('#getStarted')); await sleep(50);
  click($('#modeSignup')); await sleep(20);
  const su = $('#studentSignup').elements;
  check('signup form visible', !$('#studentSignup').hidden);
  su.name.value = 'UI Tester'; su.reg.value = reg; su.dept.value = 'Computer Science and Engineering';
  su.pass.value = 'secret123'; su.listed.checked = true;
  submit($('#studentSignup')); await sleep(400);
  check('student view after sign-up', !$('#studentView').hidden);
  check('greeting shows name', $('#hello').textContent === 'Hi UI Tester');
  check('papers are listed', $('#list').textContent.length > 0);

  // study timer
  click($('#timer')); await sleep(200);
  check('timer runs', $('#timer').textContent === 'Stop studying');
  click($('#timer')); await sleep(200);
  check('timer stops', $('#timer').textContent === 'Start studying');

  // tabs show exactly one page each
  for (const t of ['attendance', 'syllabus', 'papers', 'practice', 'ai', 'home']) {
    click($(`[data-tab="${t}"]`)); await sleep(100);
    const shown = $$('[data-page]').filter(s => !s.hidden).map(s => s.dataset.page);
    check(`tab "${t}" shows only its page`, shown.length === 1 && shown[0] === t);
  }

  click($('[data-tab="syllabus"]')); await sleep(60);
  click($('[data-syl="2"]')); await sleep(40);
  check('syllabus lists subjects', $('#syllabus').querySelectorAll('.subject, details').length >= 9);

  click($('[data-tab="practice"]')); await sleep(250);
  check('guess question loads', $('#guessQ').textContent.length > 5);
  const opt = $('#guessOpts [data-n]'); if (opt) { click(opt); await sleep(150); }
  check('guess is answered', $('#guessMsg').textContent.length > 0);
  click($('#flip')); await sleep(30);
  check('flip card reveals answer', !$('#flipBack').hidden);
  click($('#bossStart')); await sleep(50);
  check('boss battle starts', !$('#bossYes').hidden);
  click($('#bossYes')); await sleep(100);
  check('boss battle moves on', $('#bossQ').textContent.length > 3);

  click($('[data-tab="ai"]')); await sleep(30);
  click($('[data-ask="Which questions repeat?"]')); await sleep(400);
  const bots = $$('#chat .bot').map(d => d.textContent);
  check('AI helper replies', bots.length > 1 && !bots.at(-1).startsWith('Thinking'));

  click(w.document.querySelector('[data-look="night"]')); await sleep(50);
  check('night theme shows wellness cards', !$('#wellness').hidden);
  click($('#drank')); await sleep(150);
  check('water count goes up', $('#glasses').textContent.startsWith('1 glass'));
  click(w.document.querySelector('[data-look="vivid"]'));

  click(w.document.querySelector('#studentView [data-logout]')); await sleep(250);
  check('logout returns to home', !$('#homeView').hidden);

  // admin
  click($('#loginIcon')); await sleep(30);
  click($('#asAdmin')); await sleep(20);
  $('#adminLogin').elements.user.value = 'admin';
  $('#adminLogin').elements.pass.value = 'test-admin-pass';
  submit($('#adminLogin')); await sleep(400);
  check('admin desk opens', !$('#adminView').hidden);
  check('admin summary tiles render', $('#adminDash').children.length === 4);

  $('#addStudent').elements.cls.value = 'ECE - A';
  $('#addStudent').elements.list.value = `${reg}X, Roster Test`;
  submit($('#addStudent')); await sleep(250);
  check('adding a student reports it', $('#addStatus').textContent.startsWith('Added 1'));

  click($('[data-mark]')); await sleep(40);
  click($('#saveAtt')); await sleep(250);
  check('attendance saves', $('#attStatus').textContent === 'Attendance saved.');

  click($('[data-admin="papers"]')); await sleep(250);
  check('papers desk lists papers', $('#adminList').querySelectorAll('article').length >= 5);

  check('no JavaScript errors in the page', jsErrors.length === 0);
  if (jsErrors.length) console.log(jsErrors);
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  server.kill(); process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); server.kill(); process.exit(1); });
