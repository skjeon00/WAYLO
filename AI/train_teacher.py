"""Fine-tunes a teacher embedding model on the training sites and saves the checkpoint with the best validation Top-1.

  python train_teacher.py --model e5 --input ctx --out checkpoints/teacher_e5_ctx
"""
import argparse
import os
import random
import time

import torch
import torch.nn.functional as F

from dataset import DEFAULT_DATA_DIR, candidate_text, load_dataset, normalize_label, query_text, write_json
from metrics import leads_to_gold, rank_of_gold, ranking_metrics, summary_line
from teacher_model import DEVICE, TEACHERS, encode, load_teacher, score_problems


def embed_with_grad(model, texts):
    features = (model.preprocess if hasattr(model, 'preprocess') else model.tokenize)(texts)
    features = {k: v.to(model.device) for k, v in features.items() if hasattr(v, 'to')}
    return F.normalize(model(features)['sentence_embedding'].float(), dim=1)


def validation_top1(model, key, dataset, input_format):
    config = TEACHERS[key]
    site_vectors = {s: encode(model, [candidate_text(c, input_format) for c in dataset.sites[s]], config['candidate_prefix']) for s in dataset.split['val']}
    indices = [i for i in dataset.problem_indices('val') if dataset.problems[i]['gold']]
    queries = encode(model, [query_text(dataset.problems[i], input_format, dataset.site_names) for i in indices], config['query_prefix'])
    hits = sum(rank_of_gold((q @ site_vectors[dataset.problems[i]['site']].T).tolist(), dataset.problems[i]['gold']) == 1 for q, i in zip(queries, indices))
    return hits / len(indices)


def mine_negatives(dataset, base_scores):
    """Per training problem: candidates of the same screen, hardest first by the pre-training score.
    Left out of the negatives: other gold menus, menus with the same label as a gold menu, and parent menus on the way to gold.
    Problems without an answer are not trained on."""
    items = []
    for i in dataset.problem_indices('train'):
        problem = dataset.problems[i]
        if not problem['gold']:
            continue
        pool = dataset.candidates(problem)
        gold_labels = {normalize_label(pool[g]['label']) for g in problem['gold']}
        negatives = [j for j in range(len(pool)) if j not in problem['gold'] and normalize_label(pool[j]['label']) not in gold_labels
                     and not leads_to_gold(dataset, problem, j)]
        negatives.sort(key=lambda j: -base_scores[i][j])
        items.append((i, negatives))
    return items


def finetune(model, key, dataset, input_format, base_scores, epochs=6, hard_negatives=12, random_negatives=12,
             accumulation=8, temperature=0.05, seed=7, log=print):
    config = TEACHERS[key]
    rng = random.Random(seed)
    items = mine_negatives(dataset, base_scores)
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=config['lr'], weight_decay=0.01)
    total_steps = epochs * len(items)
    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda s: min(1.0, (s + 1) / 10) * max(0.0, 1 - s * accumulation / total_steps))
    scaler = torch.amp.GradScaler(enabled=DEVICE == 'cuda')
    best_top1, best_epoch, best_state = validation_top1(model, key, dataset, input_format), 0, None
    history = [round(best_top1, 3)]
    step = 0
    started = time.time()
    for epoch in range(epochs):
        model.train()
        rng.shuffle(items)
        running_loss = 0.0
        for i, negatives in items:
            problem = dataset.problems[i]
            pool = dataset.candidates(problem)
            positives = list(problem['gold'][:4])
            sampled = negatives[:hard_negatives] + rng.sample(negatives[hard_negatives:], min(random_negatives, max(0, len(negatives) - hard_negatives)))
            with torch.autocast('cuda', dtype=torch.float16, enabled=DEVICE == 'cuda'):
                q = embed_with_grad(model, [config['query_prefix'] + query_text(problem, input_format, dataset.site_names)])
                d = embed_with_grad(model, [config['candidate_prefix'] + candidate_text(pool[j], input_format) for j in positives + sampled])
            logits = (q @ d.T)[0] / temperature
            # Multi-positive InfoNCE: every gold menu of the problem counts as correct.
            loss = torch.logsumexp(logits, 0) - torch.logsumexp(logits[:len(positives)], 0)
            scaler.scale(loss / accumulation).backward()
            running_loss += loss.item()
            step += 1
            if step % accumulation == 0:
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                scaler.step(optimizer)
                scaler.update()
                scheduler.step()
                optimizer.zero_grad()
        model.eval()
        top1 = validation_top1(model, key, dataset, input_format)
        history.append(round(top1, 3))
        if top1 > best_top1:
            best_top1, best_epoch = top1, epoch + 1
            best_state = {k: v.detach().to('cpu', copy=True) for k, v in model.state_dict().items()}
        log(f'  {key} {input_format} epoch {epoch + 1}/{epochs} loss {running_loss / len(items):.3f} val Top-1 {top1:.3f} ({round(time.time() - started)}s)')
    optimizer.zero_grad()
    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()
    return {'seconds': round(time.time() - started, 1), 'selected_epoch': best_epoch, 'val_top1_by_epoch': history}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', choices=['e5', 'qwen'], required=True)
    parser.add_argument('--input', choices=['name', 'ctx'], default='ctx')
    parser.add_argument('--data', default=DEFAULT_DATA_DIR)
    parser.add_argument('--out', required=True, help='directory for the fine-tuned checkpoint and train_log.json')
    parser.add_argument('--epochs', type=int, default=6)
    parser.add_argument('--seed', type=int, default=7)
    args = parser.parse_args()

    dataset = load_dataset(args.data)
    model = load_teacher(args.model)
    base_scores, timing = score_problems(model, args.model, dataset, args.input)
    before = ranking_metrics(dataset, base_scores)
    print(summary_line(f'{args.model} / {args.input} / before', before))

    training = finetune(model, args.model, dataset, args.input, base_scores, epochs=args.epochs, seed=args.seed)
    os.makedirs(args.out, exist_ok=True)
    log = {'model': TEACHERS[args.model]['hf_id'], 'input': args.input, 'device': DEVICE, 'lr': TEACHERS[args.model]['lr'],
           'epochs': args.epochs, 'seed': args.seed, 'timing': timing, 'training': training, 'before': before}
    if training['selected_epoch'] == 0:
        # No epoch beat the pre-trained model on validation Top-1, so the pre-trained model stays the result.
        print('fine-tuning did not improve validation Top-1; no checkpoint saved')
        log['after'] = before
    else:
        model.save(args.out)
        after_scores, _ = score_problems(model, args.model, dataset, args.input)
        log['after'] = ranking_metrics(dataset, after_scores)
        print(summary_line(f'{args.model} / {args.input} / after', log['after']))
    write_json(log, os.path.join(args.out, 'train_log.json'))


if __name__ == '__main__':
    main()
