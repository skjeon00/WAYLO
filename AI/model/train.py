"""Waylo 매칭 모델 학습 (numpy만 사용, CPU에서 수 분).

모델: 글자 n-gram을 해시 버킷에 넣고, 문자열을 [버킷별 가중치 벡터(희소) ; 버킷 임베딩의 합(밀집)]으로 표현한다.
  - 희소 부분: 같은 글자 조각이 겹치면 점수가 오른다. 조각마다 중요도 w를 학습한다 ('신청' 같은 흔한 조각은 낮아진다).
  - 밀집 부분: 글자가 달라도 뜻이 같은 표현('신청'~'접수')을 가깝게 학습한다.
  점수 = 두 표현의 코사인 유사도.
학습: 실제 사이트 메뉴 라벨에 용어 사전으로 변형을 준 (안내문 표현, 메뉴) 쌍으로 대조 학습(InfoNCE).
     같은 사이트의 다른 메뉴가 오답 후보가 된다.

  python model/train.py            학습 후 extension/model/ 에 내보내기
  python model/train.py --check    기울기 수치 검증
"""
import json, os, re, sys, glob, random, unicodedata
import numpy as np
import scipy.sparse as sp

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
B, D = 1 << 15, 32
TAU = 0.07
SEED = 7


# ---------- 문자열 -> 특징 (extension/lib/model.js와 반드시 같아야 한다) ----------
def norm(s):
    s = unicodedata.normalize('NFKC', s).lower()
    return ''.join(c for c in s if unicodedata.category(c)[0] in 'LN')


def fnv(g):
    h = 2166136261
    for ch in g:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h % B


_feat_cache = {}


def feats(s):
    """정규화한 문자열의 n-gram(1,2,3) 버킷 -> 등장 횟수"""
    n = norm(s)
    if n in _feat_cache:
        return _feat_cache[n]
    out = {}
    t = '^' + n + '$'
    grams = list(n) + [t[i:i + 2] for i in range(len(t) - 1)] + [t[i:i + 3] for i in range(len(t) - 2)]
    for g in grams:
        b = fnv(g)
        out[b] = out.get(b, 0) + 1
    _feat_cache[n] = out
    return out


def to_csr(strings):
    rows, cols, vals = [], [], []
    for i, s in enumerate(strings):
        for b, c in feats(s).items():
            rows.append(i); cols.append(b); vals.append(c)
    return sp.csr_matrix((vals, (rows, cols)), shape=(len(strings), B), dtype=np.float32)


# ---------- 모델 ----------
def encode(X, w, E):
    A = X.multiply(w).tocsr()              # 희소 부분
    Dn = X @ E                             # 밀집 부분
    N = np.sqrt(np.asarray(A.multiply(A).sum(1)).ravel() + (Dn * Dn).sum(1)) + 1e-8
    return A, Dn, N


def sims(Xq, Xl, w, E):
    Aq, Dq, Nq = encode(Xq, w, E)
    Al, Dl, Nl = encode(Xl, w, E)
    T = np.asarray((Aq @ Al.T).todense()) + Dq @ Dl.T
    return T / np.outer(Nq, Nl), (Aq, Dq, Nq, Al, Dl, Nl)


def loss_and_grad(Xq, Xl, w, E, mask):
    """대칭 InfoNCE. mask[i,j]=True면 (i,j)는 오답 후보에서 제외(같은 라벨 중복 등)."""
    S, (Aq, Dq, Nq, Al, Dl, Nl) = sims(Xq, Xl, w, E)
    n = S.shape[0]
    Z = S / TAU
    Z = np.where(mask, -1e9, Z)

    def ce(Z):
        Z = Z - Z.max(1, keepdims=True)
        P = np.exp(Z); P /= P.sum(1, keepdims=True)
        return -np.log(P[np.arange(n), np.arange(n)] + 1e-12).mean(), P

    l1, P1 = ce(Z)
    l2, P2 = ce(Z.T)
    I = np.eye(n, dtype=np.float32)
    G = ((P1 - I) + (P2 - I).T) / (2 * n * TAU)      # dL/dS
    G = np.where(mask, 0, G)

    H = G / np.outer(Nq, Nl)                          # dL/dT
    r = (G * S).sum(1) / (Nq ** 2)
    c = (G * S).sum(0) / (Nl ** 2)
    gDq = H @ Dl - r[:, None] * Dq
    gDl = H.T @ Dq - c[:, None] * Dl
    gE = Xq.T @ gDq + Xl.T @ gDl

    M = (Xl.T @ H.T).T                                # n x B  (= H @ Xl)
    gw = 2 * w * np.asarray(Xq.multiply(M).sum(0)).ravel()
    Xq2, Xl2 = Xq.multiply(Xq), Xl.multiply(Xl)
    gw -= w * (np.asarray(Xq2.T @ r).ravel() + np.asarray(Xl2.T @ c).ravel())
    return (l1 + l2) / 2, gw, gE


# ---------- 학습 데이터 ----------
def load_labels(split):
    out = {}
    for f in glob.glob(os.path.join(ROOT, 'data', 'labels', '*.json')):
        d = json.load(open(f, encoding='utf-8'))
        if d.get('split', 'dev') != split:
            continue
        seen, labs = set(), []
        for x in d['labels']:
            n = norm(x['label'])
            if 2 <= len(n) <= 20 and re.search('[가-힣]', n) and n not in seen:
                seen.add(n); labs.append(x['label'])
        if len(labs) >= 30:
            out[os.path.basename(f)[:-5]] = labs
    return out


LEX = json.load(open(os.path.join(ROOT, 'model', 'lexicon.json'), encoding='utf-8'))
TERM2GROUP = {t: g for g in LEX['groups'] for t in g}
TERMS = sorted(TERM2GROUP, key=len, reverse=True)


def augment(label, rng):
    """메뉴 라벨 -> 안내문에 쓰일 법한 다른 표현"""
    r = rng.random()
    if r < 0.12:
        return label
    q = label
    hit = next((t for t in TERMS if t in label), None)
    toks = label.split()
    if hit and r < 0.70:
        q = label.replace(hit, rng.choice([x for x in TERM2GROUP[hit] if x != hit]), 1)
    else:
        op = rng.choice(['drop', 'prefix', 'suffix', 'swap', 'paren'])
        if op == 'drop' and len(toks) >= 2:
            k = rng.randrange(len(toks))
            rest = toks[:k] + toks[k + 1:]
            if len(norm(''.join(rest))) >= 3:
                q = ' '.join(rest)
        elif op == 'prefix':
            q = rng.choice(LEX['prefixes']) + ' ' + label
        elif op == 'suffix':
            q = label + ' ' + rng.choice(LEX['suffixes'])
        elif op == 'swap' and len(toks) >= 2:
            k = rng.randrange(len(toks) - 1)
            toks[k], toks[k + 1] = toks[k + 1], toks[k]
            q = ' '.join(toks)
        else:
            q = re.sub(r'\([^)]*\)', '', label).strip() or label
    if rng.random() < 0.25:
        q = q + ' ' + rng.choice(LEX['suffixes']) if rng.random() < 0.5 else rng.choice(LEX['prefixes']) + ' ' + q
    return q if len(norm(q)) >= 2 else label


def make_batch(sites, rng, per_site=96, n_sites=2):
    qs, ls = [], []
    for name in rng.sample(list(sites), n_sites):
        labs = sites[name]
        for lab in rng.sample(labs, min(per_site, len(labs))):
            ls.append(lab); qs.append(augment(lab, rng))
    nl = [norm(x) for x in ls]
    nq = [norm(x) for x in qs]
    n = len(ls)
    mask = np.zeros((n, n), dtype=bool)
    for i in range(n):
        for j in range(n):
            if i != j and (nl[i] == nl[j] or nq[i] == nl[j] or nq[i] == nq[j]):
                mask[i, j] = True
    return to_csr(qs), to_csr(ls), mask


# ---------- 평가 (사이트의 전체 메뉴 중에서 고르기) ----------
def load_tasks(path):
    tasks = []
    for site in json.load(open(path, encoding='utf-8')):
        f = os.path.join(ROOT, 'data', 'labels', site['name'] + '.json')
        if not os.path.exists(f):
            continue
        labs = sorted({x['label'] for x in json.load(open(f, encoding='utf-8'))['labels']})
        if len(labs) < 30:
            continue
        for t in site['tasks']:
            tasks.append((site['name'], t['target'], t['expect'], labs))
    return tasks


def evaluate(tasks, w, E):
    hit = 0
    cache = {}
    for name, target, expect, labs in tasks:
        if name not in cache:
            cache[name] = to_csr(labs)
        S, _ = sims(to_csr([target]), cache[name], w, E)
        if re.search(expect, labs[int(S[0].argmax())]):
            hit += 1
    return hit, len(tasks)


# ---------- 실행 ----------
def grad_check():
    rng = random.Random(0)
    sites = {'a': ['장학금 신청', '수강신청', '증명서 발급', '성적 조회', '학사일정', '등록금 납부'] * 6}
    global B
    Xq, Xl, mask = make_batch(sites, rng, per_site=6, n_sites=1)
    r = np.random.RandomState(0)
    w = (1 + 0.1 * r.randn(B)).astype(np.float64)
    E = (0.1 * r.randn(B, D)).astype(np.float64)
    L, gw, gE = loss_and_grad(Xq, Xl, w, E, mask)
    used = np.unique(Xq.nonzero()[1])[:5]
    eps = 1e-5
    worst = 0
    for b in used:
        w2 = w.copy(); w2[b] += eps
        num = (loss_and_grad(Xq, Xl, w2, E, mask)[0] - L) / eps
        worst = max(worst, abs(num - gw[b]) / (abs(num) + 1e-9))
        E2 = E.copy(); E2[b, 3] += eps
        num = (loss_and_grad(Xq, Xl, w, E2, mask)[0] - L) / eps
        worst = max(worst, abs(num - gE[b, 3]) / (abs(num) + 1e-9))
    print('기울기 상대 오차 최대', worst)


def adam(p, g, st, lr, t):
    st['m'] = 0.9 * st['m'] + 0.1 * g
    st['v'] = 0.999 * st['v'] + 0.001 * g * g
    p -= lr * (st['m'] / (1 - 0.9 ** t)) / (np.sqrt(st['v'] / (1 - 0.999 ** t)) + 1e-8)


def main():
    rng = random.Random(SEED)
    np.random.seed(SEED)
    sites = load_labels('train')
    print('학습 사이트', len(sites), '라벨', sum(map(len, sites.values())))
    dev = load_tasks(os.path.join(ROOT, 'tests', 'tasks.json'))
    w = np.ones(B, dtype=np.float32)
    E = (0.01 * np.random.randn(B, D)).astype(np.float32)
    sw = {'m': np.zeros_like(w), 'v': np.zeros_like(w)}
    sE = {'m': np.zeros_like(E), 'v': np.zeros_like(E)}
    steps = int(os.environ.get('STEPS', 3000))
    print('학습 전  dev %d/%d' % evaluate(dev, w, E))
    run = 0
    for t in range(1, steps + 1):
        Xq, Xl, mask = make_batch(sites, rng)
        L, gw, gE = loss_and_grad(Xq, Xl, w, E, mask)
        lr = 0.02 * min(1, t / 100) * (0.1 + 0.9 * (1 - t / steps))
        adam(w, gw.astype(np.float32), sw, lr, t)
        adam(E, gE.astype(np.float32), sE, lr, t)
        np.clip(w, 0, None, out=w)
        run = 0.98 * run + 0.02 * L if t > 1 else L
        if t % 500 == 0:
            print('step %d  loss %.3f  dev %d/%d' % ((t, run) + evaluate(dev, w, E)))

    out = os.path.join(ROOT, 'extension', 'model')
    os.makedirs(out, exist_ok=True)
    sw_, sE_ = float(w.max()) / 255, float(np.abs(E).max()) / 127
    wq = np.round(w / sw_).astype(np.uint8)
    Eq = np.round(E / sE_).astype(np.int8)
    with open(os.path.join(out, 'model.bin'), 'wb') as f:
        f.write(wq.tobytes()); f.write(Eq.tobytes())
    # JS와 결과가 같은지 확인할 검증 벡터 (양자화된 값으로 계산)
    wd, Ed = wq.astype(np.float32) * sw_, Eq.astype(np.float32) * sE_
    probes = [('장학금 신청', '장학복지'), ('장학금 신청', '장학금 접수'), ('증명서 발급', '제증명 신청/출력'),
              ('구직 등록', '구직신청'), ('로그인', 'Login'), ('수강신청', '수강신청/정정'), ('환급금 신청', '원격지원')]
    vec = [{'q': q, 'l': l, 's': float(sims(to_csr([q]), to_csr([l]), wd, Ed)[0][0, 0])} for q, l in probes]
    json.dump({'B': B, 'D': D, 'scaleW': sw_, 'scaleE': sE_, 'probes': vec},
              open(os.path.join(out, 'model.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('양자화 후 dev %d/%d' % evaluate(dev, wd, Ed))
    print('내보냄:', out, '(%.1f MB)' % ((wq.nbytes + Eq.nbytes) / 1e6))
    for v in vec:
        print('  %.2f  %s ~ %s' % (v['s'], v['q'], v['l']))


if __name__ == '__main__':
    if '--check' in sys.argv:
        grad_check()
    else:
        main()
