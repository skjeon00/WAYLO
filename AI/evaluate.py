"""Recomputes the metrics of a saved model on the evaluation data.

  python evaluate.py student --model checkpoints/student_distilled --mix-rule --predictions results/student_predictions.csv
  python evaluate.py teacher --model e5 --input ctx --checkpoint checkpoints/teacher_e5_ctx
  python evaluate.py stored  --scores ext
"""
import argparse
import csv
import os

from dataset import DEFAULT_DATA_DIR, load_dataset, menu_path, write_json
from metrics import leads_to_gold, rank_of_gold, ranking_metrics, summary_line, top_two


def save_predictions(dataset, scores, path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    part_of = {site: part for part in ('train', 'val') for site in dataset.split[part]}
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['problem_id', 'site', 'split', 'step', 'gold_ids', 'gold_menus', 'predicted_id', 'predicted_menu', 'predicted_score',
                         'second_score', 'gold_rank', 'top1_correct', 'leads_to_gold'])
        for problem, row in zip(dataset.problems, scores):
            pool = dataset.candidates(problem)
            top, first, second = top_two(row)
            gold = problem['gold']
            writer.writerow([problem['id'], problem['site'], part_of[problem['site']], problem['step'], ';'.join(map(str, gold)),
                             ' | '.join(menu_path(pool[g]) for g in gold), top, menu_path(pool[top]), round(first, 4), round(second, 4),
                             rank_of_gold(row, gold) if gold else '', int(top in gold) if gold else '', int(leads_to_gold(dataset, problem, top)) if gold else ''])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('kind', choices=['student', 'teacher', 'stored'])
    parser.add_argument('--model', help='student: model directory or textcnn.pt / teacher: e5, qwen or ko-sroberta')
    parser.add_argument('--checkpoint', help='teacher: fine-tuned checkpoint directory')
    parser.add_argument('--input', default=None, help='student: name or path / teacher: name, ctx')
    parser.add_argument('--mix-rule', action='store_true', help='student: combine with the rule score the way the extension does')
    parser.add_argument('--scores', choices=['lex', 'own', 'ext'], help='stored: rule / pre-distillation student / both, as saved in problems.json')
    parser.add_argument('--data', default=DEFAULT_DATA_DIR)
    parser.add_argument('--out', help='metrics JSON')
    parser.add_argument('--predictions', help='per-problem CSV')
    args = parser.parse_args()

    dataset = load_dataset(args.data)
    if args.kind == 'student':
        from distill import mix_with_rule, student_scores
        from student_model import load_student
        scores = student_scores(load_student(args.model), dataset, with_parents=(args.input == 'path'))
        if args.mix_rule:
            scores = mix_with_rule(dataset, scores)
        name = f"student {os.path.basename(os.path.normpath(args.model))} / {args.input or 'name'}{' + rule' if args.mix_rule else ''}"
    elif args.kind == 'teacher':
        from teacher_model import load_teacher, score_problems
        input_format = args.input or 'ctx'
        scores, _ = score_problems(load_teacher(args.model, args.checkpoint), args.model, dataset, input_format)
        name = f"teacher {args.model} / {input_format}{' / fine-tuned' if args.checkpoint else ''}"
    else:
        scores = [p[args.scores] for p in dataset.problems]
        name = f'stored {args.scores}'

    result = ranking_metrics(dataset, scores)
    print(summary_line(name, result))
    if args.out:
        write_json({'name': name, **result}, args.out)
    if args.predictions:
        save_predictions(dataset, scores, args.predictions)


if __name__ == '__main__':
    main()
