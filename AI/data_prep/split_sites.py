"""Splits sites (not problems) into train and validation: python data_prep/split_sites.py --data data"""
import argparse
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from dataset import DEFAULT_DATA_DIR, read_json, write_json

parser = argparse.ArgumentParser()
parser.add_argument('--data', default=DEFAULT_DATA_DIR)
parser.add_argument('--out', default=None)
parser.add_argument('--val-sites', type=int, default=6)
parser.add_argument('--seed', type=int, default=7)
args = parser.parse_args()

# Menus of one site share wording and structure, so splitting by problem would leak a site's menus into validation.
sites = sorted(read_json(os.path.join(args.data, 'problems.json'))['sites'])
random.Random(args.seed).shuffle(sites)
split = {'val': sorted(sites[:args.val_sites]), 'train': sorted(sites[args.val_sites:])}
write_json(split, args.out or os.path.join(args.data, 'split.json'))
print(split)
