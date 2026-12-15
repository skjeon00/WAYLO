# AI — 메뉴 매칭 모델

안내문의 한 단계("장학금 신청서를 작성하는 화면으로 이동한다")와 화면의 메뉴 후보들을 받아, 눌러야 할 메뉴에 높은 점수를 주는 모델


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

검증 사이트의 메뉴와 문구는 증류에 들어가지 않는다. 사이트 단위로 나눈 이유: 같은 사이트의 메뉴는 말투와 구조가 비슷해서, 문제 단위로 나누면 검증 쪽에 학습 사이트의 메뉴가 섞인다.


## 실행 순서

모든 명령은 `AI/` 안에서 실행한다.

```
# 1. 데이터

# 2. 교사 추가 학습
python train_teacher.py --model e5   --input ctx --out checkpoints/teacher_e5_ctx
python train_teacher.py --model qwen --input ctx --out checkpoints/teacher_qwen_ctx

# 3. 교사 점수 만들기
python export_teacher_scores.py --model ko-sroberta --input path --out cache/teacher_ko-sroberta.npz
python export_teacher_scores.py --model e5 --checkpoint checkpoints/teacher_e5_ctx --input ctx --out cache/teacher_e5_ctx.npz

# 4. 증류
python distill.py --teacher cache/teacher_ko-sroberta.npz --teacher-name ko-sroberta --out checkpoints/student_new
python distill.py --teacher cache/teacher_ko-sroberta.npz cache/teacher_e5_raw.npz --steps 5000 --skip-cnn --out checkpoints/student_ens   # 교사 둘 평균

# 5. 평가
python evaluate.py student --model checkpoints/student_distilled --mix-rule --out results/student.json --predictions results/student.csv
python evaluate.py teacher --model e5 --input ctx --checkpoint checkpoints/teacher_e5_ctx --out results/teacher_e5_ctx.json
python evaluate.py stored  --scores ext
node browser/evaluate_extension.js --extension ../Frontend/extension --model checkpoints/student_distilled --data data

```

## 지표 (`metrics.py`)

| 지표 | 분모 | 기준 |
|---|---|---|
| Top-1, Top-3 | 정답 있는 문제 | 정답 중 가장 높은 점수의 순위가 1 / 3 이내. 정답보다 점수가 높은 오답의 수 + 1이 순위 |
| MRR | 정답 있는 문제 | 1 / 순위의 평균 |
| 경로 Top-1 (`path_top1`) | 정답 있는 문제 | 1위가 정답이거나 정답의 상위 메뉴 (누르면 다음에 정답이 보임) |
| 확정 정확도 | 확정한 문제 | 확정 = 1위 점수 ≥ 기준, 그리고 2위와의 차이 ≥ 기준. 확정한 것 중 경로가 맞는 비율 |
| 확정 비율 | 정답 있는 문제 | 확정한 문제의 비율 |
| 정답없음 오안내율 | 정답 없는 문제 | 정답이 없는데 확정한 비율 |
