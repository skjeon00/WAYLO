// Builds ranking problems from the answer draft and the collected first-screen menus.
//   node data_prep/make_problems.js --extension ../Frontend/extension --model checkpoints/student_init \
//        --draft data/draft.json --sites ../dataset/exp/sites --out data/problems.draft.json
// One problem = (step sentence, every candidate of that site's first screen, indices of the gold candidates).
// lex / own / ext are the rule score, the student score and their mix, computed with the extension's own code.
const fs = require('fs');
const path = require('path');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const extension = path.resolve(arg('extension', path.join(__dirname, '..', '..', 'Frontend', 'extension')));
const modelDir = path.resolve(arg('model', path.join(extension, 'model')));
const M = require(path.join(extension, 'lib/matcher.js'));
const model = require(path.join(extension, 'lib/model.js'));
const bin = fs.readFileSync(path.join(modelDir, 'model.bin'));
model.load(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), JSON.parse(fs.readFileSync(path.join(modelDir, 'model.json'), 'utf8')));

const norm = (s) => String(s || '').replace(/[^0-9A-Za-z\u3131-\u318E\uAC00-\uD7A3ⅠⅡ]/g, '');
const parentPath = (c) => norm(c.parents.join('>'));
const sameMenu = (a, b) => norm(a.label) === norm(b.label) && (parentPath(a).endsWith(parentPath(b)) || parentPath(b).endsWith(parentPath(a)));
const NOT_A_MENU = /바로가기$|^본문|^주메뉴|닫기|^이전|^다음|^Previous|^Next|^로그아웃|전체메뉴|^검색$|^로그인$|^회원가입$|^일시정지$/;

const draft = JSON.parse(fs.readFileSync(arg('draft', path.join(__dirname, '..', 'data', 'draft.json')), 'utf8'));
const sitesDir = arg('sites', path.join(__dirname, '..', '..', 'dataset', 'exp', 'sites'));
const pools = {};
const out = { sites: {}, problems: [] };
for (const row of draft) {
  if (!pools[row.site]) {
    const collected = JSON.parse(fs.readFileSync(path.join(sitesDir, row.site + '.json'), 'utf8'));
    const seen = new Set();
    pools[row.site] = collected.candidates.filter((c) => {
      if (c.region === 'footer' || NOT_A_MENU.test(c.label) || c.label.length > 40) return false;
      const key = norm(c.label) + '|' + parentPath(c);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    out.sites[row.site] = pools[row.site].map((c) => ({ label: c.label, parents: c.parents }));
  }
  const pool = pools[row.site];
  let gold = [];
  if (row.answer_label) {
    const answer = { label: row.answer_label, parents: row.answer_parents };
    gold = pool.map((c, i) => (sameMenu(c, answer) ? i : -1)).filter((i) => i >= 0);
    if (!gold.length) { console.log('answer not found among candidates:', row.id); continue; }
  }
  const lex = pool.map((c) => +M.lexical(row.step, c.label).toFixed(4));
  const own = pool.map((c) => +model.score(row.step, c.label).toFixed(4));
  const ext = lex.map((x, i) => +(x >= 0.95 ? x : 0.5 * x + 0.5 * own[i]).toFixed(4));
  out.problems.push({ id: row.id, site: row.site, task: row.task, step: row.step, gold, lex, own, ext });
}
fs.writeFileSync(arg('out', path.join(__dirname, '..', 'data', 'problems.draft.json')), JSON.stringify(out));
console.log('problems', out.problems.length, 'with answer', out.problems.filter((p) => p.gold.length).length, 'sites', Object.keys(out.sites).length);
