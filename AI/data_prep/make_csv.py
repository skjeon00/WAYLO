"""Writes the answer table and the candidate table as CSV: python data_prep/make_csv.py --data data"""
import argparse
import csv
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from dataset import DEFAULT_DATA_DIR, load_dataset, menu_path, read_json

parser = argparse.ArgumentParser()
parser.add_argument('--data', default=DEFAULT_DATA_DIR)
args = parser.parse_args()

dataset = load_dataset(args.data)
draft = {row['id']: row for row in read_json(os.path.join(args.data, 'draft.json'))}
part_of = {site: part for part in ('train', 'val') for site in dataset.split[part]}

with open(os.path.join(args.data, 'menu_matches.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    writer = csv.writer(f)
    writer.writerow(['problem_id', 'site', 'site_name', 'split', 'task', 'step', 'candidate_count', 'draft_answer', 'review_result', 'checked_by',
                     'verified', 'has_answer', 'gold_ids', 'gold_menus', 'guide_when_no_answer'])
    for p in dataset.problems:
        pool = dataset.candidates(p)
        # verified = a review result and the reviewer are both on record
        verified = 'yes' if p.get('verified') and p.get('checked_by') else 'no'
        writer.writerow([p['id'], p['site'], dataset.site_names.get(p['site'], ''), part_of[p['site']], p['task'], p['step'], len(pool),
                         draft[p['id']].get('answer') or '', p.get('verified', ''), p.get('checked_by', ''), verified, 'yes' if p['gold'] else 'no',
                         ';'.join(map(str, p['gold'])), ' | '.join(menu_path(pool[g]) for g in p['gold']), p.get('guide', '')])

with open(os.path.join(args.data, 'candidates.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    writer = csv.writer(f)
    writer.writerow(['site', 'candidate_id', 'label', 'parents'])
    for site, pool in dataset.sites.items():
        for i, c in enumerate(pool):
            writer.writerow([site, i, c['label'], ' > '.join(c['parents'])])
print('problems', len(dataset.problems), 'candidates', sum(len(v) for v in dataset.sites.values()))
