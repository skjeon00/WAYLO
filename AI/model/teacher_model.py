import time

import numpy as np
import torch

from dataset import candidate_text, query_text

DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'

TEACHERS = {
    'e5': {'hf_id': 'intfloat/multilingual-e5-small', 'query_prefix': 'query: ', 'candidate_prefix': 'passage: ', 'lr': 2e-5, 'max_seq_length': 96},
    # Qwen takes a task instruction on the query side only; candidates are encoded as they are.
    'qwen': {'hf_id': 'Qwen/Qwen3-Embedding-0.6B',
             'query_prefix': 'Instruct: Retrieve the web element that the user should click next to complete the current step, considering the user type and action.\nQuery: ',
             'candidate_prefix': '', 'lr': 1e-5, 'max_seq_length': 96},
    # Used without fine-tuning as the teacher of the student shipped in the extension.
    'ko-sroberta': {'hf_id': 'jhgan/ko-sroberta-multitask', 'query_prefix': '', 'candidate_prefix': '', 'lr': None, 'max_seq_length': None},
}


def load_teacher(key, checkpoint=None, device=DEVICE):
    from sentence_transformers import SentenceTransformer
    config = TEACHERS[key]
    model = SentenceTransformer(checkpoint or config['hf_id'], device=device)
    if config['max_seq_length']:
        model.float()   # Qwen loads as bfloat16, which gradient clipping does not support
        model.max_seq_length = config['max_seq_length']
    return model


def encode(model, texts, prefix, batch_size=64):
    return model.encode([prefix + t for t in texts], normalize_embeddings=True, batch_size=batch_size,
                        show_progress_bar=False, convert_to_numpy=True).astype(np.float32)


def score_problems(model, key, dataset, input_format, batch_size=64):
    """Returns (scores per problem, timing). Candidates of a site are embedded once and reused by its problems."""
    config = TEACHERS[key]
    if DEVICE == 'cuda':
        torch.cuda.reset_peak_memory_stats()
    started = time.time()
    site_vectors = {site: encode(model, [candidate_text(c, input_format) for c in cands], config['candidate_prefix'], batch_size)
                    for site, cands in dataset.sites.items()}
    candidate_seconds = time.time() - started
    started = time.time()
    queries = encode(model, [query_text(p, input_format, dataset.site_names) for p in dataset.problems], config['query_prefix'], batch_size)
    query_seconds = time.time() - started
    scores = [(queries[i] @ site_vectors[p['site']].T).tolist() for i, p in enumerate(dataset.problems)]
    n_candidates = sum(len(c) for c in dataset.sites.values())
    timing = {'candidate_embedding_seconds': round(candidate_seconds, 1), 'ms_per_candidate': round(1000 * candidate_seconds / n_candidates, 2),
              'ms_per_query_with_cached_candidates': round(1000 * query_seconds / len(dataset.problems), 2),
              'peak_gpu_gb': round(torch.cuda.max_memory_allocated() / 1e9, 2) if DEVICE == 'cuda' else None}
    return scores, timing
