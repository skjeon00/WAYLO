import numpy as np

from dataset import normalize_label


def rank_of_gold(scores, gold):
    best = max(scores[g] for g in gold)
    return 1 + sum(1 for i, v in enumerate(scores) if v > best and i not in gold)


def leads_to_gold(dataset, problem, index):
    """Gold itself, or a parent menu on the way to gold (clicking it reveals the gold menu)."""
    pool = dataset.candidates(problem)
    label = normalize_label(pool[index]['label'])
    return index in problem['gold'] or any(normalize_label(parent) == label for g in problem['gold'] for parent in pool[g]['parents'])


def top_two(scores):
    order = np.argsort(scores)[::-1]
    return int(order[0]), float(scores[order[0]]), float(scores[order[1]]) if len(order) > 1 else 0.0


def confirm_counts(dataset, scores, indices, threshold, margin):
    right = wrong = no_answer_confirmed = no_answer = 0
    for i in indices:
        problem = dataset.problems[i]
        top, first, second = top_two(scores[i])
        confirmed = first >= threshold and first - second >= margin
        if not problem['gold']:
            no_answer += 1
            no_answer_confirmed += confirmed
        elif confirmed:
            if leads_to_gold(dataset, problem, top):
                right += 1
            else:
                wrong += 1
    return right, wrong, no_answer_confirmed, no_answer


def choose_confirm_rule(dataset, scores):
    # The rule is fitted on training sites only and applied unchanged to validation sites.
    train = dataset.problem_indices('train')
    thresholds = sorted({round(top_two(scores[i])[1], 3) for i in train})

    def gain(rule):
        right, wrong, no_answer_confirmed, _ = confirm_counts(dataset, scores, train, *rule)
        return right - 2 * wrong - 2 * no_answer_confirmed

    return max(((t, m) for t in thresholds for m in (0.0, 0.01, 0.02, 0.05)), key=gain)


def ranking_metrics(dataset, scores):
    """scores[i] = one score per candidate of problem i. Top-k and MRR use problems that have an answer."""
    rule = choose_confirm_rule(dataset, scores)
    out = {'confirm_rule': {'threshold': rule[0], 'margin': rule[1]}}
    for part in ('train', 'val'):
        indices = dataset.problem_indices(part)
        answered = [i for i in indices if dataset.problems[i]['gold']]
        ranks = [rank_of_gold(scores[i], dataset.problems[i]['gold']) for i in answered]
        right, wrong, no_answer_confirmed, no_answer = confirm_counts(dataset, scores, indices, *rule)
        by_site = {}
        for i, rank in zip(answered, ranks):
            by_site.setdefault(dataset.problems[i]['site'], []).append(rank == 1)
        out[part] = {
            'problems_with_answer': len(answered),
            'problems_without_answer': no_answer,
            'top1': round(float(np.mean([r == 1 for r in ranks])), 3),
            'top3': round(float(np.mean([r <= 3 for r in ranks])), 3),
            'mrr': round(float(np.mean([1 / r for r in ranks])), 3),
            'path_top1': round(float(np.mean([leads_to_gold(dataset, dataset.problems[i], top_two(scores[i])[0]) for i in answered])), 3),
            'confirmed_precision': round(right / (right + wrong), 3) if right + wrong else None,
            'confirmed_rate': round((right + wrong) / len(answered), 3),
            'no_answer_misguide_rate': round(no_answer_confirmed / no_answer, 3) if no_answer else None,
            'site_top1': {s: round(float(np.mean(v)), 3) for s, v in sorted(by_site.items())},
            'site_mean_top1': round(float(np.mean([np.mean(v) for v in by_site.values()])), 3),
        }
    return out


def summary_line(name, metrics):
    v = metrics['val']
    return (f"{name:34s} val Top-1 {v['top1']:.3f} Top-3 {v['top3']:.3f} MRR {v['mrr']:.3f} path {v['path_top1']:.3f} | "
            f"confirmed precision {v['confirmed_precision']} rate {v['confirmed_rate']} no-answer misguide {v['no_answer_misguide_rate']} | "
            f"train Top-1 {metrics['train']['top1']:.3f}")


def threshold_report(dataset, name, scores):
    """Score-threshold-only report used in the 2026-12-07 distillation logs (results/distill_*.json).
    sure_right and misguide are divided by every validation problem, including those without an answer."""
    problems = dataset.problems

    def counts(indices, threshold):
        right = wrong = caught = no_answer = 0
        for i in indices:
            top = int(np.argmax(scores[i]))
            sure = scores[i][top] >= threshold
            if not problems[i]['gold']:
                no_answer += 1
                caught += (not sure)
                wrong += sure
            elif sure:
                right += top in problems[i]['gold']
                wrong += top not in problems[i]['gold']
        return right, wrong, caught, no_answer

    row = {'method': name}
    for part in ('train', 'val'):
        answered = [i for i in dataset.problem_indices(part) if problems[i]['gold']]
        ranks = [rank_of_gold(scores[i], problems[i]['gold']) for i in answered]
        row[part] = {'n': len(answered), 'top1': round(sum(r == 1 for r in ranks) / len(ranks), 3),
                     'top3': round(sum(r <= 3 for r in ranks) / len(ranks), 3), 'mrr': round(float(np.mean([1 / r for r in ranks])), 3)}
    train, val = dataset.problem_indices('train'), dataset.problem_indices('val')
    threshold = max(sorted({round(max(scores[i]), 3) for i in train}), key=lambda t: (lambda c: c[0] - 2 * c[1])(counts(train, t)))
    right, wrong, caught, no_answer = counts(val, threshold)
    row['conf'] = {'threshold': threshold, 'sure_right': round(right / len(val), 3), 'misguide': round(wrong / len(val), 3), 'none_caught': f'{caught}/{no_answer}'}
    return row
