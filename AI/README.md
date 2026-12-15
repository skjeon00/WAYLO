# AI — 메뉴 매칭 모델

안내문의 한 단계("장학금 신청서를 작성하는 화면으로 이동한다")와 화면의 메뉴 후보들을 받아, 눌러야 할 메뉴에 높은 점수를 주는 모델이다.
큰 임베딩 모델(교사)의 점수를 1MB짜리 모델(학생)에 옮겨 브라우저 확장 안에서 돌린다.

이 문서의 수치는 코드와 실행 기록에서 확인한 것만 적었다. 구현만 하고 실행하지 않은 것은 "실행 상태" 표에 구분했다.

## 폴더

```
AI/
  dataset.py                 데이터 읽기, 모델 입력 글 형식
  metrics.py                 지표 (Top-1, Top-3, MRR, 확정 안내)
  teacher_model.py           교사 모델 목록과 불러오기, 후보 점수 계산
  train_teacher.py           교사 추가 학습, 체크포인트 저장
  export_teacher_scores.py   증류에 쓸 교사 벡터 만들기
  student_model.py           학생 모델 구조 (다른 파일은 여기서 import)
  distill.py                 지식 증류, 학생 저장
  evaluate.py                저장된 모델 다시 채점, 문제별 예측 저장
  lexicon.json               비슷한 말 묶음 (증류용 문구를 만들 때 사용)
  requirements.txt
  data/                      정답 데이터 (data/README.md)
  data_prep/                 데이터 변환·분할 (make_problems.js, split_sites.py, apply_review.py, make_csv.py, make_sample.py)
  browser/evaluate_extension.js   확장 코드 그대로 채점 (발표에 쓰는 학생 수치)
  checkpoints/
    student_init/            증류 전 학생 (증류의 시작점)
    student_distilled/       증류한 학생. Frontend/extension/model 과 같은 파일
    student_cnn/textcnn.pt   비교용 CNN 학생
  colab/run_experiment.ipynb 위 Python 파일을 Colab GPU에서 순서대로 실행
  results/                   실행 기록
  train.py, eval.js          증류 이전의 첫 학생 학습 코드 (기존 파일, 그대로 둠)
```

## 모델

### 교사 (실제로 쓴 사전학습 모델)

| 이름 | 모델 ID | 입력 앞에 붙이는 글 | 쓰임 |
|---|---|---|---|
| ko-sroberta | `jhgan/ko-sroberta-multitask` | 없음 | **확장에 든 학생의 교사.** 추가 학습 없이 사용 |
| e5 | `intfloat/multilingual-e5-small` | 목표 `query: `, 후보 `passage: ` | 교사 비교, 추가 학습 |
| qwen | `Qwen/Qwen3-Embedding-0.6B` | 목표에만 지시문 `Instruct: … Query: ` | 교사 비교, 추가 학습 |

교사 추가 학습 설정 (`train_teacher.py`)

| 항목 | 값 |
|---|---|
| 방식 | 전체 가중치 학습. **LoRA는 쓰지 않았다** |
| 손실 | 정답이 여럿인 InfoNCE: `logsumexp(전체 후보) − logsumexp(정답들)`, 온도 0.05 |
| 한 문제의 후보 | 정답(최대 4개) + 같은 화면의 오답 24개 (학습 전 점수가 높은 12개 + 무작위 12개) |
| 오답에서 뺀 것 | 다른 정답, 정답과 이름이 같은 메뉴, 정답으로 가는 상위 메뉴 |
| 학습 데이터 | 학습 사이트의 정답 있는 문제 (정답 없는 문제는 넣지 않음) |
| 학습률 | E5 2e-5, Qwen 1e-5. AdamW, weight decay 0.01, 처음 10번 갱신은 warmup 뒤 선형 감소 |
| 배치 | 문제 1개씩 계산하고 8문제마다 한 번 갱신 (gradient accumulation 8), 기울기 크기 1.0으로 제한 |
| epoch | 최대 6. epoch마다 검증 사이트 Top-1을 재고 가장 높았던 시점의 가중치를 저장 |
| 시드 | 7 |
| 입력 길이 | 최대 96 토큰. GPU에서는 float16 autocast |
| 입력 형식 | `name`: 단계 문구 ↔ 메뉴 이름 / `ctx`: `현재 단계: …\n현재 페이지: …` ↔ `메뉴명: …\n상위 영역: 상위 > 상위` |

### 학생 (`student_model.py`)

확장에 든 학생은 **Transformer가 아니다.** 토크나이저와 층이 없는 글자 조각 해시 모델이다.

| 항목 | HashNgramStudent (확장에 들어감) |
|---|---|
| 입력 | 문자열. NFKC 정리, 소문자, 글자·숫자만 남김 |
| 조각 | 1글자, 그리고 `^문자열$`의 2글자·3글자 조각 |
| 해시 | FNV-1a (UTF-16 단위), 32,768칸 |
| 가중치 | 칸마다 가중치 1개(32,768) + 칸마다 32차원 벡터(32,768 × 32) = 1,081,344개 |
| 문장 벡터 | `[조각 수 × 칸 가중치 (32,768차원, 희소) ; 조각 수 × 칸 벡터의 합 (32차원)]`을 정규화 |
| 점수 | 목표 벡터와 후보 벡터의 내적 (코사인 유사도). 목표와 후보가 같은 모델을 쓴다 |
| 저장 | 가중치 uint8 + 벡터 int8 = `model.bin` 1,081,344바이트 (1.03MB), 배율은 `model.json` |
| 브라우저 추론 | `Frontend/extension/lib/model.js` (같은 계산) |

비교용 `CharCnnStudent`: 글자 임베딩 64 → Conv1d 커널 2·3·4·5 (각 64채널) → 최대값 풀링 → Linear 256→128. 136,768개. 확장에는 넣지 않았다.

확장은 학생 점수를 그대로 쓰지 않는다. `Frontend/extension/lib/matcher.js`가 글자 겹침 규칙 점수와 섞고(규칙 점수 0.95 이상이면 규칙, 아니면 둘의 평균), 상위 메뉴 점수를 더한 뒤, 확정 / 후보 2~3개 / 못 찾음을 정한다.

### 증류 (`distill.py`)

| 항목 | 값 |
|---|---|
| 손실 | `KL(softmax(학생 점수 × scale) ‖ softmax(교사 점수 / 0.05)) + 5 × MSE(학생 점수, 교사 점수)` |
| 정답 손실 | **없다.** 사람이 확인한 정답은 증류에 쓰지 않는다 |
| scale | 학습되는 값, 처음 20, 학습률 0.05 |
| 한 번에 보는 양 | 학습 사이트 1곳의 후보 최대 256개 × 문구 48개 (그 사이트 24 + 전체에서 24) |
| 문구 | 학습 사이트의 메뉴 이름으로 만든 문장(메뉴당 3개, 비슷한 말 바꿔 쓰기 포함) + 그 사이트 문제의 단계·업무 문구. 10,576개 |
| 교사가 보는 후보 | 항상 `상위 > 상위 > 메뉴 이름` |
| 학생이 보는 후보 | 절반은 상위 메뉴 포함, 절반은 이름만 |
| 최적화 | Adam. 해시 학생 0.003, CNN 학생 0.002. 3,000번 |
| 시작점 | 해시 학생은 `checkpoints/student_init`, CNN 학생은 무작위 |
| 시드 | 7 (문구 생성), 11 (배치 뽑기) |
| 교사 점수와 후보의 대응 | 교사 벡터 파일의 i번째 줄 = 글 목록의 i번째 글. 글 목록의 SHA-1을 파일에 넣어 두고 증류할 때 다르면 멈춘다 |

검증 사이트의 메뉴와 문구는 증류에 들어가지 않는다. 사이트 단위로 나눈 까닭: 같은 사이트의 메뉴는 말투와 구조가 비슷해서, 문제 단위로 나누면 검증 쪽에 학습 사이트의 메뉴가 섞인다.

## 설치

```
pip install -r requirements.txt
```

`requirements.txt`는 이 PC(CPU, Python 3.11.7)에서 실제로 쓴 버전이다. Node 22.19.0. Colab 실행은 `pip install -U sentence-transformers`로 그때의 최신 버전을 받았고 버전을 기록하지 않았다.

## 실행 순서

모든 명령은 `AI/` 안에서 실행한다.

```
# 1. 데이터 (이미 data/ 에 들어 있다. 다시 만드는 방법은 data/README.md)

# 2. 교사 추가 학습 (GPU 권장). 학습 전후 지표는 <out>/train_log.json
python train_teacher.py --model e5   --input ctx --out checkpoints/teacher_e5_ctx
python train_teacher.py --model qwen --input ctx --out checkpoints/teacher_qwen_ctx

# 3. 교사 점수 만들기
python export_teacher_scores.py --model ko-sroberta --input path --out cache/teacher_ko-sroberta.npz
python export_teacher_scores.py --model e5 --checkpoint checkpoints/teacher_e5_ctx --input ctx --out cache/teacher_e5_ctx.npz

# 4. 증류 (CPU). model.bin, model.json, textcnn.pt, distill_log.json 이 <out> 에 생긴다
python distill.py --teacher cache/teacher_ko-sroberta.npz --teacher-name ko-sroberta --out checkpoints/student_new
python distill.py --teacher cache/teacher_ko-sroberta.npz cache/teacher_e5_raw.npz --steps 5000 --skip-cnn --out checkpoints/student_ens   # 교사 둘 평균

# 5. 평가
python evaluate.py student --model checkpoints/student_distilled --mix-rule --out results/student.json --predictions results/student.csv
python evaluate.py teacher --model e5 --input ctx --checkpoint checkpoints/teacher_e5_ctx --out results/teacher_e5_ctx.json
python evaluate.py stored  --scores ext
node browser/evaluate_extension.js --extension ../Frontend/extension --model checkpoints/student_distilled --data data

# 6. 확장에 넣기: <out>/model.bin 과 model.json 을 Frontend/extension/model/ 로 복사.
#    model.json 의 "none"(이 점수 아래면 못 찾음으로 처리, 지금 0.48)은 손으로 넣은 값이다.
```

교사 둘 평균에 쓰는 `cache/teacher_e5_raw.npz`는 `python export_teacher_scores.py --model e5 --input path --batch-size 16 --out cache/teacher_e5_raw.npz`로 만든다.

샘플 데이터로 빠르게 확인할 때는 모든 명령에 `--data data/sample`을 붙이고 `--epochs 1`, `--steps 40`을 준다.

## 지표 (`metrics.py`)

| 지표 | 분모 | 기준 |
|---|---|---|
| Top-1, Top-3 | 정답 있는 문제 | 정답 중 가장 높은 점수의 순위가 1 / 3 이내. 정답보다 점수가 높은 오답의 수 + 1이 순위 |
| MRR | 정답 있는 문제 | 1 / 순위의 평균 |
| 경로 Top-1 (`path_top1`) | 정답 있는 문제 | 1위가 정답이거나 정답의 상위 메뉴 (누르면 다음에 정답이 보임) |
| 확정 정확도 | 확정한 문제 | 확정 = 1위 점수 ≥ 기준, 그리고 2위와의 차이 ≥ 기준. 확정한 것 중 경로가 맞는 비율 |
| 확정 비율 | 정답 있는 문제 | 확정한 문제의 비율 |
| 정답없음 오안내율 | 정답 없는 문제 | 정답이 없는데 확정한 비율 |

확정 기준 두 값은 학습 사이트에서 `맞음 − 2×틀림 − 2×정답없음 오안내`가 가장 큰 조합으로 정하고 검증 사이트에 그대로 쓴다.
`results/distill_*.json`과 `distill_log.json`의 `conf`는 예전 방식(점수 기준만, 분모는 정답 없는 문제를 포함한 검증 문제 전체)이다. `metrics.threshold_report` 참고.
`browser/evaluate_extension.js`의 Top-3·MRR은 확장이 남기는 상위 8개 안에서 센다. 확정은 확장의 판단(`decide`)이 "확정"인 경우다.

## 결과

### 실행 상태

| 내용 | 구현 | 실행 | 기록 |
|---|---|---|---|
| ko-sroberta → 해시 학생·CNN 학생 증류 (3,000번) | O | O (2026-12-07, CPU) | `results/distill_2026-12-07_ko-sroberta.json`, 가중치 `checkpoints/` |
| ko-sroberta + E5 평균 → 해시 학생 (5,000번) | O | O (2026-12-15, CPU). 채택하지 않음 | `results/distill_2026-12-15_ko-sroberta+e5.json`. 가중치는 저장소에 없음 |
| 교사 기준선 (추가 학습 없음) | O | O (2026-12-07, CPU) | `results/baseline_2026-12-07.json` |
| E5·Qwen 추가 학습과 비교 | O | O (2026-12-15, Colab T4, **검증 전 정답**) | `results/teacher_comparison_colab_2026-12-15.md` (화면에서 옮겨 적음). 결과 파일과 체크포인트는 남지 않음 |
| **검증된 정답으로** 교사 추가 학습 | O | **X** (샘플 데이터로 동작만 확인) | - |
| 추가 학습한 E5·Qwen으로 학생 증류 | O | 결과를 확인하지 못함 | - |
| 증류에 정답 손실을 함께 쓰기 | X | X | - |
| 확장에 든 학생을 검증된 정답으로 채점 | O | O (2026-12-15) | `results/extension_eval_verified_answers.txt`, `results/student_*_verified.json` |
| 별도 사이트에서의 최종 평가 | - | **X** (최종 평가용 사이트는 팀이 따로 정하며 이 데이터에 없음) | - |

2026-12-15 17시 이전의 기록은 모두 검증 전 초안 정답(`data/problems.draft.json`)으로 잰 것이다.

### 모델 선택에 쓴 검증 결과 (검증 사이트 6곳, 정답 있는 문제 61개, 정답 없는 문제 6개)

확장에 든 학생, **검증된 정답**, 확장 코드 그대로 (`browser/evaluate_extension.js`)

| Top-1 | Top-3 | MRR | 경로 Top-1 | 확정 정확도 | 확정 비율 | 정답없음 오안내 |
|---|---|---|---|---|---|---|
| 75.4% (46/61) | 91.8% (56/61) | 0.847 | 82.0% | 96.0% (24/25) | 41.0% | 0.0% (0/6) |

같은 데이터, Python 채점 (`evaluate.py`, 상위 메뉴 점수와 확장의 판단 단계 없음)

| 모델 | Top-1 | Top-3 | MRR | 경로 Top-1 |
|---|---|---|---|---|
| 규칙만 (`stored --scores lex`) | 63.9% | 85.2% | 0.748 | 83.6% |
| 증류 전 학생 (이름만) | 55.7% | 70.5% | 0.636 | 68.9% |
| 증류 전 학생 + 규칙 | 63.9% | 83.6% | 0.745 | 83.6% |
| 증류한 학생 (이름만) | 67.2% | 77.0% | 0.733 | 78.7% |
| **증류한 학생 + 규칙** | **70.5%** | **85.2%** | **0.783** | **86.9%** |
| CNN 학생 (이름만) | 67.2% | 75.4% | 0.733 | 78.7% |

교사 (검증 전 정답, 검증 사이트 Top-1): ko-sroberta 상위 메뉴 포함 82.0% (`results/baseline_2026-12-07.json`), E5 ctx 추가 학습 후 85.2%, Qwen ctx 추가 학습 후 82.0% (`results/teacher_comparison_colab_2026-12-15.md`). 추가 학습의 epoch를 검증 사이트 점수로 골랐으므로 "추가 학습 후" 수치는 낙관적이다.

### 최종 평가

아직 하지 않았다. 위 수치는 모두 모델 선택에 쓴 검증 사이트의 수치이며, 처음 보는 사이트에서의 성능으로 인용하면 안 된다. 문제가 61개라 한 문제가 1.6%p다.

## 큰 파일

| 파일 | 크기 | 위치 |
|---|---|---|
| 사전학습 교사 | E5 471MB, ko-sroberta 약 420MB, Qwen 1.19GB | Hugging Face에서 처음 실행할 때 내려받는다 |
| 추가 학습한 교사 | 위와 같음 | 저장소에 없다. `train_teacher.py --out`으로 만들고 `--checkpoint`로 불러온다 |
| 교사 벡터 (`cache/*.npz`) | 약 45MB | 저장소에 없다. `export_teacher_scores.py`로 만든다 |
| 학생 | 1.03MB / 0.56MB | `checkpoints/`에 들어 있다 |

`cache/`와 `checkpoints/teacher_*`는 git에 올리지 않는다(`.gitignore`).

## 실행 확인 (2026-12-15, CPU)

정리한 코드가 원래 실험과 같은 계산을 하는지 확인한 내용이다. 성능 측정이 아니다.

| 확인 | 명령 | 결과 |
|---|---|---|
| 초안 문제 다시 만들기 | `node data_prep/make_problems.js … --model checkpoints/student_init` | 저장된 `problems.draft.json`과 후보·정답·점수가 모두 같음 |
| 사이트 분할 | `python data_prep/split_sites.py` | 저장된 `split.json`과 같음 |
| 검증 반영 | `python data_prep/apply_review.py …` | 실험에 쓴 `problems.json`과 정답이 모두 같음 (맞음 150, 여러 개 31, 없음 16, 틀림 3) |
| 증류용 글 목록 | `distill.build_queries`, `teacher_text_list` | 문구 10,576개, 글 15,227개. 12/7 실행의 목록과 같음 |
| 교사 벡터 | `python export_teacher_scores.py --model ko-sroberta --input path …` | 12/7 벡터와 최대 차이 2.1e-7 (부동소수 오차) |
| 12/7 증류 재실행 (초안 정답, 3,000번) | `python distill.py --teacher …ko-sroberta.npz --data <초안 데이터>` | 기록된 지표 8줄(교사, 규칙, 증류 전, 해시 학생 4줄)이 소수 셋째 자리까지 같음. `model.bin`은 1,081,344바이트 중 3바이트만 다름. CNN 학생은 다시 돌리지 않음 |
| 저장된 학생 채점 | `python evaluate.py student …`, `node browser/evaluate_extension.js …` | 위 "결과"의 수치 |
| 샘플로 이어 돌리기 | 아래 | 끝까지 실행됨 |

재실행 기록: `results/rerun_check_2026-12-15_distill_ko-sroberta_draft_answers.log`

샘플 데이터(사이트 3곳, 문제 29개)로 교사 학습 → 교사 점수 → 증류 → 평가를 이어 돌렸다. **성능 수치가 아니라 파일과 인자가 이어지는지만 본 것이다.**

```
python train_teacher.py --model e5 --input ctx --data data/sample --epochs 1 --out <tmp>/teacher_e5_ctx
python export_teacher_scores.py --model e5 --checkpoint <tmp>/teacher_e5_ctx --input ctx --data data/sample --out <tmp>/teacher_e5_ctx.npz
python distill.py --teacher <tmp>/teacher_e5_ctx.npz --data data/sample --steps 40 --out <tmp>/student
python evaluate.py student --model <tmp>/student --mix-rule --data data/sample --out <tmp>/student_metrics.json --predictions <tmp>/student_predictions.csv
python evaluate.py student --model <tmp>/student/textcnn.pt --input path --data data/sample
python evaluate.py teacher --model e5 --input ctx --checkpoint <tmp>/teacher_e5_ctx --data data/sample
python evaluate.py stored --scores ext --data data/sample
```

- 교사: 1 epoch 45초(CPU), 체크포인트와 `train_log.json` 저장됨
- 교사 점수: 글 718개
- 증류: 해시 학생 40번 13초, CNN 학생 40번 12초, `model.bin`·`model.json`·`textcnn.pt`·`distill_log.json` 저장됨
- 평가: 지표 JSON과 문제별 CSV(29줄) 저장됨

확인하지 못한 것: Qwen 실행(이 PC에 GPU가 없음), `colab/run_experiment.ipynb` 실행, 교사 둘 평균 증류의 재실행.
