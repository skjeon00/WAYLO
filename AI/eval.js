// node model/eval.js [dev|test]  — 사이트의 전체 메뉴 라벨 중에서 고르는 과제로 점수 방식들을 비교한다.
//   dev  = 규칙과 임계값을 맞추는 데 쓴 사이트 (tests/tasks.json)
//   test = 과제를 미리 고정해 두고 마지막에만 재는 처음 보는 사이트 (tests/tasks_test.json)
const fs = require('fs');
const path = require('path');
const M = require('../extension/lib/matcher.js');
const model = require('../extension/lib/model.js');

const ROOT = path.join(__dirname, '..');
const split = process.argv[2] || 'dev';
const verbose = process.argv.includes('-v');
const taskFile = split === 'test' ? 'tasks_test.json' : 'tasks.json';

const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/model/model.json'), 'utf8'));
const bin = fs.readFileSync(path.join(ROOT, 'extension/model/model.bin'));
model.load(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), meta);

// 학습 스크립트(파이썬)와 추론부(JS)가 같은 값을 내는지 확인
const drift = Math.max(...meta.probes.map((p) => Math.abs(model.score(p.q, p.l) - p.s)));
console.log(`파이썬-JS 점수 차이 최대 ${drift.toExponential(1)}`);
if (drift > 1e-3) { console.log('불일치: 추론부를 확인하세요'); process.exit(1); }

const lexical = M.lexical;
const scorers = {
  '규칙+사전': lexical,
  '학습 모델': (t, l) => model.score(t, l),
  '결합(최댓값)': (t, l) => Math.max(lexical(t, l), model.score(t, l)),
  '결합(평균)': (t, l) => 0.5 * lexical(t, l) + 0.5 * model.score(t, l),
};

const tasks = [];
for (const site of JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', taskFile), 'utf8'))) {
  const f = path.join(ROOT, 'data/labels', site.name + '.json');
  if (!fs.existsSync(f)) continue;
  const labels = [...new Set(JSON.parse(fs.readFileSync(f, 'utf8')).labels.map((x) => x.label))];
  if (labels.length < 30) continue;
  for (const t of site.tasks) tasks.push({ site: site.name, labels, ...t });
}

const result = {};
for (const [name, fn] of Object.entries(scorers)) {
  M.setScorer(fn);
  const c = { n: tasks.length, top1: 0, top3: 0, 확신정답: 0, 후보정답: 0, 후보틀림: 0, 오안내: 0, 못찾음: 0 };
  for (const t of tasks) {
    const want = new RegExp(t.expect);
    const ranked = M.rank(t.target, t.labels.map((label) => ({ label })));
    const uniq = [...new Set(ranked.map((r) => r.label))];
    const ok1 = uniq.length > 0 && want.test(uniq[0]);
    if (ok1) c.top1++;
    if (uniq.slice(0, 3).some((u) => want.test(u))) c.top3++;
    const d = M.decide(ranked);
    const picks = d.picks.map((p) => p.label);
    if (d.tier === 'none') c.못찾음++;
    else if (d.tier === 'high') want.test(picks[0]) ? c.확신정답++ : c.오안내++;
    else picks.some((p) => want.test(p)) ? c.후보정답++ : c.후보틀림++;
    if (verbose) console.log(`  [${name}] ${ok1 ? 'ok  ' : 'miss'} ${t.site} | ${t.target} -> ${uniq[0] || '-'} (${ranked[0] ? ranked[0].score.toFixed(2) : ''} ${d.tier})`);
  }
  result[name] = c;
}
M.setScorer(null);

console.log(`\n[${split}] 과제 ${tasks.length}개`);
console.log('방식           Top-1  Top-3  확신정답  후보정답  후보틀림  오안내  못찾음');
for (const [name, c] of Object.entries(result)) {
  console.log(`${name.padEnd(10)}    ${String(c.top1).padStart(3)}    ${String(c.top3).padStart(3)}      ${String(c.확신정답).padStart(3)}       ${String(c.후보정답).padStart(3)}       ${String(c.후보틀림).padStart(3)}     ${String(c.오안내).padStart(3)}     ${String(c.못찾음).padStart(3)}`);
}
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', `eval_${split}.json`), JSON.stringify({ at: new Date().toISOString(), tasks: tasks.length, result }, null, 1));
