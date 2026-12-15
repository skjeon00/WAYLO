"""Embeds every text the distillation uses with a teacher and stores the vectors.

  python export_teacher_scores.py --model ko-sroberta --input path --out cache/teacher_ko-sroberta.npz
  python export_teacher_scores.py --model e5 --checkpoint checkpoints/teacher_e5_ctx --input ctx --out cache/teacher_e5_ctx.npz

Teacher score of (query text, candidate text) = q[query row] @ d[candidate row].
"""
import argparse
import hashlib
import json
import os

import numpy as np

from dataset import DEFAULT_DATA_DIR, candidate_text, load_dataset
from distill import DEFAULT_LEXICON, build_queries, teacher_text_list
from teacher_model import TEACHERS, encode, load_teacher


def text_list_digest(texts):
    return hashlib.sha1(json.dumps(texts, ensure_ascii=False).encode('utf-8')).hexdigest()


def as_teacher_inputs(texts, input_format):
    """Distillation texts are plain sentences (queries) or 'parent > parent > label' paths (candidates).
    A fine-tuned teacher must see them in the format it was trained on."""
    if input_format == 'path':
        return texts, texts

    def candidate(text):
        parts = text.split(' > ')
        return candidate_text({'label': parts[-1], 'parents': parts[:-1]}, input_format)

    queries = ['현재 단계: ' + t for t in texts] if input_format == 'ctx' else texts
    return queries, [candidate(t) for t in texts]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', choices=list(TEACHERS), required=True)
    parser.add_argument('--checkpoint', help='fine-tuned checkpoint directory from train_teacher.py')
    parser.add_argument('--input', choices=['path', 'name', 'ctx'], default='path')
    parser.add_argument('--data', default=DEFAULT_DATA_DIR)
    parser.add_argument('--lexicon', default=DEFAULT_LEXICON)
    parser.add_argument('--out', required=True)
    parser.add_argument('--batch-size', type=int, default=32)
    parser.add_argument('--half', action='store_true', help='store float16 (smaller file)')
    args = parser.parse_args()

    dataset = load_dataset(args.data)
    _, all_queries = build_queries(dataset, args.lexicon)
    texts = teacher_text_list(dataset, all_queries)
    model = load_teacher(args.model, args.checkpoint)
    config = TEACHERS[args.model]
    as_query, as_candidate = as_teacher_inputs(texts, args.input)
    q = encode(model, as_query, config['query_prefix'], args.batch_size)
    same_inputs = as_query == as_candidate and config['query_prefix'] == config['candidate_prefix']
    d = q if same_inputs else encode(model, as_candidate, config['candidate_prefix'], args.batch_size)
    dtype = np.float16 if args.half else np.float32
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    # Rows follow the order of teacher_text_list(); the digest lets distill.py refuse vectors built from another text list.
    np.savez_compressed(args.out, q=q.astype(dtype), d=d.astype(dtype), texts_sha1=text_list_digest(texts))
    print('texts', len(texts), '->', args.out)


if __name__ == '__main__':
    main()
