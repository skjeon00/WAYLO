# 데이터

공공기관·대학 사이트 18곳의 **첫 화면(로그인 전)** 에서 모은 메뉴와, "이 단계에서 눌러야 할 메뉴"를 적은 문제 200개다.
개인정보, 로그인 정보, 세션 값은 없다. 로그인 뒤에만 보이는 화면은 수집하지 않았다.

## 파일

| 파일 | 용도 |
|---|---|
| `menu_matches.csv` | 문제 200개의 정답표 (사람이 읽는 용도). `data_prep/make_csv.py`가 만든다 |
| `candidates.csv` | 사이트별 후보 메뉴 5,263개. `gold_ids`가 가리키는 번호표 |
| `problems.json` | **학습·평가 코드가 실제로 읽는 파일.** 검증 결과가 반영된 정답 |
| `problems.draft.json` | 검증 전 초안 정답. 2026-12-15 이전 실행 기록은 모두 이 파일로 잰 것이다 |
| `draft.json` | 초안 원본 (문제 문구, 초안 정답, 헷갈리는 오답) |
| `split.json` | 사이트 단위 분할 (학습 12곳 / 검증 6곳) |
| `sites_meta.json` | 사이트 코드 → 이름 |
| `sample/` | 사이트 3곳, 문제 29개만 자른 것. 실행 확인용이며 성능 측정에는 쓰지 않는다 |

실제 학습은 CSV가 아니라 `problems.json`으로 했다. CSV는 같은 내용을 표로 옮긴 것이다.

## menu_matches.csv

| 열 | 내용 |
|---|---|
| `problem_id` | 문제 번호 (`사이트코드-번호`) |
| `site`, `site_name` | 사이트 코드와 이름 |
| `split` | `train` 또는 `val`. 같은 사이트의 문제는 모두 같은 쪽에 있다 |
| `task` | 사용자가 하려는 일 (예: 국가장학금 신청) |
| `step` | 목표 문구. 모델에 넣는 입력 (예: 장학금 신청서를 작성하는 화면으로 이동한다) |
| `candidate_count` | 그 사이트의 후보 메뉴 수. 문제의 후보는 그 사이트 후보 전체다 |
| `draft_answer` | **AI가 쓴 초안 정답** (상위 메뉴 → 메뉴). 비어 있으면 초안이 "정답 없음" |
| `review_result` | 실제 사이트에서 확인한 결과: 맞음 / 정답 여러 개 / 틀림 / 정답 없음 |
| `checked_by` | 확인한 주체: `person` 사람이 직접, `ai_tool` AI 도구가 브라우저를 조작해 확인, `ai_tool+person` 둘 다, 빈칸은 기록 없음 |
| `verified` | 확인 결과와 확인 주체가 모두 기록된 줄만 `yes` |
| `has_answer` | 이 사이트 첫 화면 후보 안에 정답이 있는지 |
| `gold_ids` | 정답 후보 번호 (`candidates.csv`의 `candidate_id`, 여럿이면 `;`) |
| `gold_menus` | 정답 메뉴를 글로 적은 것 (`상위 > 상위 > 메뉴`, 여럿이면 ` \| `) |
| `guide_when_no_answer` | 정답 없음일 때 대신 안내할 곳 (기록된 줄만) |

`candidates.csv`: `site`, `candidate_id`(사이트 안에서 0부터), `label`(메뉴 이름), `parents`(상위 메뉴, 바깥쪽부터 ` > `).

## 건수

- 문제 200개: 정답 있음 183, 정답 없음 17
- 학습 사이트 12곳: 정답 있음 122, 정답 없음 11 / 검증 사이트 6곳: 정답 있음 61, 정답 없음 6
- 확인 결과: 맞음 150, 정답 여러 개 31, 정답 없음 16, 틀림 3
- 확인 주체: AI 도구 178, AI 도구와 사람 8, 사람 6, 기록 없음 8 → `verified = yes` 192줄

## 초안과 검증의 구분

1. 초안: 수집한 메뉴를 보고 AI가 문제와 정답을 썼다 (`draft.json`, `problems.draft.json`).
2. 검증: 팀원 4명이 사이트를 나눠 맡아 실제 사이트에서 눌러 확인했다. 대부분은 팀원이 로그인해 둔 브라우저를 AI 도구가 조작해 확인했고, 일부만 사람이 직접 눌러 봤다. `checked_by`가 그 구분이다.
3. 반영: `data_prep/apply_review.py`가 검증 엑셀을 읽어 `problems.json`을 만든다. 검증 엑셀은 저장소의 `dataset/exp/review/`에 있다.

알려진 한계
- 건강보험-12는 "관련 사이트 → 국민연금공단"이 답으로 적혔지만 수집한 후보에 그 항목이 없어 정답 없음으로 남았다.
- 검증 메모에만 적힌 "같은 화면으로 가는 다른 버튼" 10여 개는 정답에 넣지 않았다.
- 한국사능력검정시험 사이트는 2026-12-21 종료, 12-28 새 사이트 예정이라 다시 수집해야 한다.

## 다시 만드는 순서

```
node data_prep/make_problems.js --extension ../Frontend/extension --model checkpoints/student_init --draft data/draft.json --sites ../dataset/exp/sites --out data/problems.draft.json
python data_prep/split_sites.py --data data
python data_prep/apply_review.py --draft data/problems.draft.json --review ../dataset/exp/review --out data/problems.json
python data_prep/make_csv.py --data data
python data_prep/make_sample.py --data data --out data/sample
```

`problems.json`의 `lex`/`own`/`ext`는 확장의 규칙 점수, 증류 전 학생 모델 점수, 둘을 섞은 점수다(후보마다 하나). 기준선 비교에 쓴다.
