"""Distils teacher similarity scores into the small student models.

  python distill.py --teacher cache/teacher_ko-sroberta.npz --init checkpoints/student_init --out checkpoints/student_distilled

Training uses no answer labels: only menus of the training sites, sentences generated from those menu names,
and the teacher's scores for them. Validation sites contribute neither menus nor sentences.
"""
import argparse
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from dataset import DEFAULT_DATA_DIR, load_dataset, menu_path, read_json, write_json
from metrics import threshold_report
from student_model import BUCKETS, DENSE_DIM, CharCnnStudent, HashNgramStudent

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_LEXICON = os.path.join(HERE, 'lexicon.json')
PROBES = [('장학금 신청', '장학복지'), ('장학금 신청', '장학금 접수'), ('증명서 발급', '제증명 신청/출력'), ('구직 등록', '구직신청'),
          ('로그인', 'Login'), ('수강신청', '수강신청/정정'), ('환급금 신청', '원격지원')]


def object_particle(word):
    last = word.strip()[-1:] or '가'
    return '을' if '가' <= last <= '힣' and (ord(last) - 0xAC00) % 28 else '를'


def label_variants(candidate, rng, synonym_group, terms):
    label = candidate['label']
    out = [label, f'{label} 메뉴를 누른다', f'{label} 화면으로 이동한다', f'{label}{object_particle(label)} 선택한다', f'{label} 하는 곳을 찾는다']
    if candidate['parents']:
        out.append(f"{candidate['parents'][-1]} 메뉴에서 {label}{object_particle(label)} 찾는다")
    for term in terms:
        if term in label and len(synonym_group[term]) > 1:
            synonym = rng.choice([x for x in synonym_group[term] if x != term])
            out.append(label.replace(term, synonym, 1) + rng.choice(['', ' 메뉴로 이동한다', ' 화면을 연다']))
            break
    return rng.sample(out, min(3, len(out)))


def build_queries(dataset, lexicon_path=DEFAULT_LEXICON):
    """Training sentences per training site: variants of its menu names plus the step/task sentences of its problems."""
    lexicon = read_json(lexicon_path)
    synonym_group = {term: group for group in lexicon['groups'] for term in group}
    terms = sorted(synonym_group, key=len, reverse=True)
    rng = random.Random(7)
    queries = {site: [] for site in dataset.split['train']}
    for site in dataset.split['train']:
        for candidate in dataset.sites[site]:
            if 2 <= len(candidate['label']) <= 30:
                queries[site] += label_variants(candidate, rng, synonym_group, terms)
        queries[site] += [p['step'] for p in dataset.problems if p['site'] == site] + [p['task'] for p in dataset.problems if p['site'] == site]
        queries[site] = sorted(set(queries[site]))
    all_queries = sorted({q for site in dataset.split['train'] for q in queries[site]})
    return queries, all_queries


def teacher_text_list(dataset, all_queries):
    return sorted(set(all_queries) | {p['step'] for p in dataset.problems} | {menu_path(c) for site in dataset.sites for c in dataset.sites[site]})


class TeacherScores:
    """Looks up teacher vectors by text. Vector row i belongs to texts[i]."""

    def __init__(self, npz_paths, texts):
        from export_teacher_scores import text_list_digest
        self.row = {text: i for i, text in enumerate(texts)}
        self.vectors = []
        for path in npz_paths:
            saved = np.load(path)
            assert len(saved['q']) == len(texts) and str(saved['texts_sha1']) == text_list_digest(texts), f'{path} was built from a different text list'
            self.vectors.append((torch.from_numpy(saved['q'].astype(np.float32)), torch.from_numpy(saved['d'].astype(np.float32))))

    def _one(self, k, queries, candidates):
        q, d = self.vectors[k]
        return q[[self.row[t] for t in queries]] @ d[[self.row[t] for t in candidates]].T

    def __call__(self, queries, candidates):
        t = self._one(0, queries, candidates)
        if len(self.vectors) == 1:
            return t
        # Two teachers: average their per-query z-scores, then restore the first teacher's mean and a slightly wider spread
        # (averaging shrinks the spread).
        t2 = self._one(1, queries, candidates)
        mean, std = t.mean(1, keepdim=True), t.std(1, keepdim=True) + 1e-6
        z = ((t - mean) / std + (t2 - t2.mean(1, keepdim=True)) / (t2.std(1, keepdim=True) + 1e-6)) / 2
        return mean + std * z * 1.2


def distill(student, dataset, teacher, queries, all_queries, steps, lr, name, log=print):
    optimizer = torch.optim.Adam(student.parameters(), lr=lr)
    scale = nn.Parameter(torch.tensor(20.0))
    optimizer.add_param_group({'params': [scale], 'lr': 0.05})
    rng = random.Random(11)
    train_sites = dataset.split['train']
    started = time.time()
    running = None
    for step in range(1, steps + 1):
        site = rng.choice(train_sites)
        candidates = rng.sample(dataset.sites[site], min(256, len(dataset.sites[site])))
        # Half of the sentences come from other sites so the student also learns pairs that share no characters.
        batch_queries = rng.sample(queries[site], min(24, len(queries[site]))) + rng.sample(all_queries, 24)
        paths = [menu_path(c) for c in candidates]
        teacher_scores = teacher(batch_queries, paths)   # the teacher always sees the parent menus
        # The student sees the bare label half of the time, because the extension may call it with or without parents.
        shown = [path if rng.random() < 0.5 else c['label'] for path, c in zip(paths, candidates)]
        student_scores = student(batch_queries) @ student(shown).T
        # Loss = KL between the two rankings over the candidates (teacher temperature 0.05, student scale learned)
        #        + 5 * MSE on the raw scores, which keeps the student's absolute scores usable as a confidence threshold.
        # There is no term for human-verified answers.
        kl = F.kl_div(F.log_softmax(student_scores * scale, 1), F.softmax(teacher_scores / 0.05, 1), reduction='batchmean')
        loss = kl + 5.0 * F.mse_loss(student_scores, teacher_scores)
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        if isinstance(student, HashNgramStudent):
            with torch.no_grad():
                student.w.clamp_(min=0)
        running = loss.item() if running is None else 0.98 * running + 0.02 * loss.item()
        if step % 500 == 0 or step == steps:
            log(f'  {name} {step}/{steps} loss {running:.3f} ({round(time.time() - started)}s)')
            sys.stdout.flush()
    return student.eval()


def student_scores(student, dataset, with_parents):
    with torch.no_grad():
        site_vectors = {site: student([menu_path(c) if with_parents else c['label'] for c in cands]) for site, cands in dataset.sites.items()}
        queries = student([p['step'] for p in dataset.problems])
        return [(queries[i] @ site_vectors[p['site']].T).tolist() for i, p in enumerate(dataset.problems)]


def mix_with_rule(dataset, scores):
    """The extension's scorer: rule score if it is near-exact (>= 0.95), otherwise the mean of rule and model scores."""
    return [[x if x >= 0.95 else 0.5 * x + 0.5 * y for x, y in zip(p['lex'], s)] for p, s in zip(dataset.problems, scores)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--teacher', nargs='+', required=True, help='one .npz from export_teacher_scores.py, or two to average')
    parser.add_argument('--teacher-name', default=None)
    parser.add_argument('--init', default=os.path.join(HERE, 'checkpoints', 'student_init'), help='hash student to start from')
    parser.add_argument('--out', required=True)
    parser.add_argument('--data', default=DEFAULT_DATA_DIR)
    parser.add_argument('--lexicon', default=DEFAULT_LEXICON)
    parser.add_argument('--steps', type=int, default=3000)
    parser.add_argument('--skip-cnn', action='store_true')
    args = parser.parse_args()

    torch.manual_seed(7)
    random.seed(7)
    np.random.seed(7)
    torch.set_num_threads(min(10, os.cpu_count() or 2))

    dataset = load_dataset(args.data)
    problems = dataset.problems
    queries, all_queries = build_queries(dataset, args.lexicon)
    texts = teacher_text_list(dataset, all_queries)
    teacher = TeacherScores(args.teacher, texts)
    teacher_name = args.teacher_name or ' + '.join(os.path.basename(p) for p in args.teacher)
    print('train sites', len(dataset.split['train']), 'sentences', len(all_queries), 'menus', sum(len(dataset.sites[s]) for s in dataset.split['train']))

    def report(name, scores):
        row = threshold_report(dataset, name, scores)
        print(f"{name:40s} train Top1 {row['train']['top1']:.3f} | val Top1 {row['val']['top1']:.3f} Top3 {row['val']['top3']:.3f} MRR {row['val']['mrr']:.3f} | "
              f"sure-right {row['conf']['sure_right']:.3f} misguide {row['conf']['misguide']:.3f} no-answer caught {row['conf']['none_caught']}")
        sys.stdout.flush()
        return row

    rows = []
    with torch.no_grad():
        rows.append(report(f'teacher {teacher_name} (with parents)', [teacher([p['step']], [menu_path(c) for c in dataset.candidates(p)])[0].tolist() for p in problems]))
    rows.append(report('rule only', [p['lex'] for p in problems]))
    rows.append(report('before distillation: student', [p['own'] for p in problems]))
    rows.append(report('before distillation: rule + student', [p['ext'] for p in problems]))

    hash_student = distill(HashNgramStudent.from_quantized(args.init), dataset, teacher, queries, all_queries, args.steps, 0.003, 'hash student')
    hash_student.save_quantized(args.out, PROBES)   # weights are rounded to 8 bits here, so the scores below are those of the shipped file
    by_name, by_path = student_scores(hash_student, dataset, False), student_scores(hash_student, dataset, True)
    rows.append(report('hash student (label only)', by_name))
    rows.append(report('hash student (with parents)', by_path))
    rows.append(report('rule + hash student (label only)', mix_with_rule(dataset, by_name)))
    rows.append(report('rule + hash student (with parents)', mix_with_rule(dataset, by_path)))

    sizes = {'hash student': {'params': BUCKETS + BUCKETS * DENSE_DIM, 'MB_int8': round((BUCKETS + BUCKETS * DENSE_DIM) / 1e6, 2)}}
    if not args.skip_cnn:
        cnn = distill(CharCnnStudent(sorted({ch for t in texts for ch in t})), dataset, teacher, queries, all_queries, args.steps, 0.002, 'cnn student')
        cnn.save(os.path.join(args.out, 'textcnn.pt'))
        by_name, by_path = student_scores(cnn, dataset, False), student_scores(cnn, dataset, True)
        rows.append(report('cnn student (label only)', by_name))
        rows.append(report('cnn student (with parents)', by_path))
        rows.append(report('rule + cnn student (label only)', mix_with_rule(dataset, by_name)))
        rows.append(report('rule + cnn student (with parents)', mix_with_rule(dataset, by_path)))
        n_params = sum(p.numel() for p in cnn.parameters())
        sizes['cnn student'] = {'params': n_params, 'MB_float32': round(n_params * 4 / 1e6, 2)}
    write_json({'teacher': teacher_name, 'steps': args.steps, 'split': dataset.split, 'sentences': len(all_queries), 'size': sizes, 'rows': rows},
               os.path.join(args.out, 'distill_log.json'))


if __name__ == '__main__':
    main()
