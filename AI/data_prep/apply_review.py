"""Applies the review spreadsheets to the draft problems.

  python data_prep/apply_review.py --draft data/problems.draft.json --review ../dataset/exp/review --out data/problems.json

Sheet '검증': column A problem id, P result, Q actual answer, S other menus that are also correct, U reviewer.
  맞음 keep / 정답 여러 개 add the menus in S / 틀림 replace with Q / 정답 없음 clear the answer (Q keeps where to go instead)
"""
import argparse
import collections
import glob
import os
import re
import sys

from openpyxl import load_workbook

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from dataset import normalize_label, read_json, write_json

parser = argparse.ArgumentParser()
parser.add_argument('--draft', required=True)
parser.add_argument('--review', required=True, help='directory with the reviewed .xlsx files')
parser.add_argument('--out', required=True)
args = parser.parse_args()

data = read_json(args.draft)


def find_candidates(site, text):
    """'parent → menu' text -> candidate indices of that site; parents narrow the match when they are given."""
    parts = [x.strip() for x in re.split(r'\s*(?:→|>)\s*', text) if x.strip()]
    if not parts:
        return []
    label, parents = normalize_label(parts[-1]), [normalize_label(x) for x in parts[:-1]]
    pool = data['sites'][site]
    same_label = [i for i, c in enumerate(pool) if normalize_label(c['label']) == label]
    if parents:
        def shares_parent(i):
            return any(normalize_label(p) in parents or any(q and (q in normalize_label(p) or normalize_label(p) in q) for q in parents) for p in pool[i]['parents'])
        narrowed = [i for i in same_label if shares_parent(i)]
        if narrowed:
            return narrowed
    return same_label


def reviewer_kind(text):
    by_tool = 'AI' in text
    by_person = '팀원' in text or '사용자' in text
    return 'ai_tool+person' if by_tool and by_person else 'ai_tool' if by_tool else 'person' if by_person else ''


reviews = {}
for path in sorted(glob.glob(os.path.join(args.review, '*.xlsx'))):
    sheet = load_workbook(path)['검증']
    for r in range(2, sheet.max_row + 1):
        cell = lambda c: str(sheet.cell(r, c).value or '').strip()
        if cell(1):
            reviews[cell(1)] = {'result': cell(16), 'actual': cell(17), 'also': cell(19), 'checked_by': reviewer_kind(cell(21))}

counts, not_applied = collections.Counter(), []
for problem in data['problems']:
    review = reviews.get(problem['id'])
    if not review:
        not_applied.append(problem['id'] + ': no review row')
        continue
    counts[review['result']] += 1
    gold = list(problem['gold'])
    if review['result'] == '정답 없음':
        gold = []
        problem['guide'] = review['actual'] if review['actual'].startswith('(이 사이트에 없음') else ''
    elif review['result'] == '틀림':
        found = find_candidates(problem['site'], review['actual'])
        if found:
            gold = found
        else:
            not_applied.append(f"{problem['id']}: actual answer not among candidates: {review['actual']}")
    elif review['result'] == '정답 여러 개':
        for text in re.split(r'[;\n]+', review['also']):
            if not text.strip():
                continue
            found = find_candidates(problem['site'], text.strip())
            if found:
                gold += [i for i in found if i not in gold]
            else:
                not_applied.append(f"{problem['id']}: extra answer not among candidates: {text.strip()}")
    elif review['result'] != '맞음':
        not_applied.append(f"{problem['id']}: unknown result {review['result']!r}")
    problem['gold'] = gold
    problem['verified'] = review['result']
    problem['checked_by'] = review['checked_by']

write_json(data, args.out, indent=None)
print(dict(counts), '| with answer', sum(1 for p in data['problems'] if p['gold']), '| without', sum(1 for p in data['problems'] if not p['gold']))
for line in not_applied:
    print('not applied:', line)
