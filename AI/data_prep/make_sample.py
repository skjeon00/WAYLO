"""Cuts a small dataset for a quick end-to-end run: python data_prep/make_sample.py --data data --out data/sample"""
import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from dataset import DEFAULT_DATA_DIR, read_json, write_json

parser = argparse.ArgumentParser()
parser.add_argument('--data', default=DEFAULT_DATA_DIR)
parser.add_argument('--out', default=os.path.join(DEFAULT_DATA_DIR, 'sample'))
args = parser.parse_args()

split = {'train': ['academyinfo', 'historyexam'], 'val': ['passport']}
keep = set(split['train'] + split['val'])
data = read_json(os.path.join(args.data, 'problems.json'))
names = read_json(os.path.join(args.data, 'sites_meta.json'))
write_json({'sites': {s: v for s, v in data['sites'].items() if s in keep}, 'problems': [p for p in data['problems'] if p['site'] in keep]},
           os.path.join(args.out, 'problems.json'), indent=None)
write_json(split, os.path.join(args.out, 'split.json'))
write_json({s: n for s, n in names.items() if s in keep}, os.path.join(args.out, 'sites_meta.json'))
