import io
import json
import os
import unicodedata
from dataclasses import dataclass

DEFAULT_DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')


def read_json(path):
    with io.open(path, encoding='utf-8') as f:
        return json.load(f)


def write_json(obj, path, indent=1):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with io.open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent)


@dataclass
class MenuDataset:
    problems: list     # {id, site, task, step, gold: [candidate index], lex, own, ext}
    sites: dict        # site -> [{label, parents}], a problem's candidates are its whole site list
    split: dict        # {'train': [site], 'val': [site]}
    site_names: dict

    def problem_indices(self, part):
        return [i for i, p in enumerate(self.problems) if p['site'] in self.split[part]]

    def candidates(self, problem):
        return self.sites[problem['site']]


def load_dataset(data_dir=DEFAULT_DATA_DIR):
    data = read_json(os.path.join(data_dir, 'problems.json'))
    names_path = os.path.join(data_dir, 'sites_meta.json')
    return MenuDataset(
        problems=data['problems'],
        sites=data['sites'],
        split=read_json(os.path.join(data_dir, 'split.json')),
        site_names=read_json(names_path) if os.path.exists(names_path) else {},
    )


def normalize_label(text):
    text = unicodedata.normalize('NFKC', text).lower()
    return ''.join(ch for ch in text if unicodedata.category(ch)[0] in 'LN')


def menu_path(candidate):
    parents = candidate['parents']
    return (' > '.join(parents[-2:]) + ' > ' if parents else '') + candidate['label']


# Input formats shared by every teacher so that models are compared on the same information.
#   name: step sentence vs. menu label only
#   ctx : step sentence + page name vs. menu label + up to two parent menus
def query_text(problem, input_format, site_names):
    if input_format == 'name':
        return problem['step']
    page = site_names.get(problem['site'], '')
    return '현재 단계: ' + problem['step'] + ('\n현재 페이지: ' + page if page else '')


def candidate_text(candidate, input_format):
    if input_format == 'name':
        return candidate['label']
    if not candidate['parents']:
        return '메뉴명: ' + candidate['label']
    return '메뉴명: ' + candidate['label'] + '\n상위 영역: ' + ' > '.join(candidate['parents'][-2:])
