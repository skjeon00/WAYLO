"""Student models. Input: list of strings. Output: L2-normalised vectors; score = dot product of query and candidate vectors.

HashNgramStudent is the model shipped in the browser extension (Frontend/extension/lib/model.js runs the same arithmetic).
CharCnnStudent was trained for comparison only.
"""
import io
import json
import os
import unicodedata

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

BUCKETS = 1 << 15
DENSE_DIM = 32

_feature_cache = {}


def normalize(text):
    text = unicodedata.normalize('NFKC', text).lower()
    return ''.join(ch for ch in text if unicodedata.category(ch)[0] in 'LN')


def fnv1a_bucket(gram):
    # Hashes UTF-16 code units so that buckets match String.charCodeAt in the browser.
    h = 2166136261
    for ch in gram:
        code = ord(ch)
        units = [code] if code < 0x10000 else [0xD800 + ((code - 0x10000) >> 10), 0xDC00 + ((code - 0x10000) & 0x3FF)]
        for unit in units:
            h ^= unit
            h = (h * 16777619) & 0xFFFFFFFF
    return h % BUCKETS


def ngram_counts(text):
    """Character 1-grams plus 2- and 3-grams over '^text$', counted per hash bucket."""
    n = normalize(text)
    if n not in _feature_cache:
        padded = '^' + n + '$'
        grams = list(n) + [padded[i:i + 2] for i in range(len(padded) - 1)] + [padded[i:i + 3] for i in range(len(padded) - 2)]
        counts = {}
        for gram in grams:
            bucket = fnv1a_bucket(gram)
            counts[bucket] = counts.get(bucket, 0) + 1
        _feature_cache[n] = counts
    return _feature_cache[n]


def count_matrix(strings):
    x = torch.zeros(len(strings), BUCKETS)
    for row, text in enumerate(strings):
        for bucket, count in ngram_counts(text).items():
            x[row, bucket] = count
    return x


class HashNgramStudent(nn.Module):
    """vector = normalise([counts * bucket_weight (sparse, 32768) ; counts @ bucket_embedding (dense, 32)]).
    32768 + 32768*32 = 1,081,344 parameters, stored as 8-bit values (1.03 MB)."""

    def __init__(self, bucket_weight=None, bucket_embedding=None):
        super().__init__()
        self.w = nn.Parameter(torch.ones(BUCKETS) if bucket_weight is None else bucket_weight)
        self.E = nn.Parameter(torch.zeros(BUCKETS, DENSE_DIM) if bucket_embedding is None else bucket_embedding)

    @classmethod
    def from_quantized(cls, model_dir):
        with io.open(os.path.join(model_dir, 'model.json'), encoding='utf-8') as f:
            meta = json.load(f)
        with open(os.path.join(model_dir, 'model.bin'), 'rb') as f:
            raw = f.read()
        w = np.frombuffer(raw, np.uint8, BUCKETS).astype(np.float32) * meta['scaleW']
        e = np.frombuffer(raw, np.int8, BUCKETS * DENSE_DIM, BUCKETS).astype(np.float32).reshape(BUCKETS, DENSE_DIM) * meta['scaleE']
        return cls(torch.from_numpy(w), torch.from_numpy(e))

    def forward(self, strings):
        x = count_matrix(strings)
        return F.normalize(torch.cat([x * self.w.clamp(min=0), x @ self.E], 1), dim=1)

    def quantize_(self):
        """Rounds weights to the 8-bit grid used in the browser, in place. Returns (uint8 weights, int8 embedding, scales)."""
        w = self.w.detach().clamp(min=0).numpy()
        e = self.E.detach().numpy()
        scale_w, scale_e = float(w.max()) / 255, float(np.abs(e).max()) / 127
        wq, eq = np.round(w / scale_w).astype(np.uint8), np.round(e / scale_e).astype(np.int8)
        with torch.no_grad():
            self.w.copy_(torch.from_numpy(wq.astype(np.float32) * scale_w))
            self.E.copy_(torch.from_numpy(eq.astype(np.float32) * scale_e))
        return wq, eq, scale_w, scale_e

    def save_quantized(self, model_dir, probes=()):
        """Writes model.bin / model.json in the layout the extension loads."""
        os.makedirs(model_dir, exist_ok=True)
        wq, eq, scale_w, scale_e = self.quantize_()
        with open(os.path.join(model_dir, 'model.bin'), 'wb') as f:
            f.write(wq.tobytes() + eq.tobytes())
        with torch.no_grad():
            probe_scores = [{'q': q, 'l': l, 's': float(self([q]) @ self([l]).T)} for q, l in probes]
        with io.open(os.path.join(model_dir, 'model.json'), 'w', encoding='utf-8') as f:
            json.dump({'B': BUCKETS, 'D': DENSE_DIM, 'scaleW': scale_w, 'scaleE': scale_e, 'probes': probe_scores}, f, ensure_ascii=False, indent=1)


class CharCnnStudent(nn.Module):
    """Character embedding 64 -> Conv1d kernels 2/3/4/5 (64 channels each) -> max pool -> Linear 256->128."""

    MAX_CHARS = 48

    def __init__(self, chars):
        super().__init__()
        self.chars = list(chars)
        self.char_index = {ch: i + 2 for i, ch in enumerate(self.chars)}   # 0 = padding, 1 = unknown
        self.emb = nn.Embedding(len(self.chars) + 2, 64, padding_idx=0)
        self.convs = nn.ModuleList([nn.Conv1d(64, 64, k, padding=k // 2) for k in (2, 3, 4, 5)])
        self.out = nn.Linear(256, 128)

    def forward(self, strings):
        length = min(self.MAX_CHARS, max(5, max(len(s) for s in strings)))
        ids = torch.zeros(len(strings), length, dtype=torch.long)
        for row, text in enumerate(strings):
            for col, ch in enumerate(text[:length]):
                ids[row, col] = self.char_index.get(ch, 1)
        x = self.emb(ids).transpose(1, 2)
        padding = (ids == 0).unsqueeze(1)
        pooled = [F.relu(conv(x))[:, :, :length].masked_fill(padding, -1e4).max(2).values for conv in self.convs]
        return F.normalize(self.out(torch.cat(pooled, 1)), dim=1)

    def save(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        torch.save({'state': self.state_dict(), 'chars': self.chars}, path)

    @classmethod
    def load(cls, path):
        saved = torch.load(path, map_location='cpu')
        model = cls(saved['chars'])
        model.load_state_dict(saved['state'])
        return model


def load_student(path):
    if os.path.isdir(path):
        return HashNgramStudent.from_quantized(path).eval()
    return CharCnnStudent.load(path).eval()
