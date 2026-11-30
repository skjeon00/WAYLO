# 데이터 (수집, 과제 정의, 측정)

확장이 메뉴를 잘 찾는지 배우고 시험받는 데 쓰는 데이터를 만드는 곳이다.

실제 사이트에서 메뉴 이름을 모으고 "이 문구엔 이 메뉴가 정답" 같은 시험 문제를 만든 다음 실제 사이트에서 얼마나 맞히는지 확인한다.

## 파일

- `tests/dump.js` — 사이트의 클릭 가능한 메뉴 이름 수집 → data/labels/
- `tests/sites.json` — 수집 대상 사이트 63곳 (학습 51 / 조정 5 / 최종 평가 7로 분리)
- `tests/coverage.js` — 실제 사이트에서 확장을 켜고 정답 여부 측정 → data/coverage.json
- `tests/tasks.json` — 개발용 사이트 과제 (문구 → 정답 메뉴)
- `tests/tasks_test.json` — 처음 보는 사이트 과제 (평가 전에 고정)
- `tests/harness.js` — 브라우저 구동 공용 도구
- `data/labels` — 수집한 메뉴 이름 (63개 사이트)
- `data/coverage.json` — 실제 사이트 측정 결과
- `docs/demo` — 시연용 안내문

