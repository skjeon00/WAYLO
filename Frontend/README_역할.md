# 프론트엔드 (크롬 확장 화면과 동작)

사용자가 보는 것 전부. 사이드패널 화면, 페이지 위의 안내 박스, 단계 이동, 되묻기·길 벗어남 알림, 음성, 다국어, 신청 기록.

## 파일

- `extension/manifest.json` — 확장 설정 (권한, 스크립트 등록)
- `extension/sidepanel.html` — 사이드패널 화면
- `extension/sidepanel.js` — 사이드패널 동작: 안내문 입력, 요약·조건 카드, 되묻기, 길 벗어남 알림, 음성, 기록
- `extension/content.js` — 페이지 안에서 도는 코드: 화면의 메뉴 읽기, 파란 박스 표시, 클릭 감지, 단계 넘기기
- `extension/lib/i18n.js` — 화면 문구 (한국어·영어)
- `extension/pdftext.js` — PDF에서 글자 뽑기
- `extension/vendor` — PDF 읽기 라이브러리 (pdf.js, 외부 코드)
- `practice` — 연습용 가상 포털 (시연·테스트용 사이트)
- `tests/harness.js` — 확장을 실제 브라우저에 올려 테스트하는 공용 도구
- `tests/e2e.js` — 설치형 자동 테스트 26개
- `tests/e2e_features.js` — 기능 요구사항(FR-09~17)과 트리 메뉴 테스트 44개
- `tests/fixtures` — 테스트용 PDF
- `package.json` — 테스트 도구 설치 목록

## 실행

```
npm install
node tests/e2e.js
node tests/e2e_features.js
```

## 발표에서 설명할 것

- FR-01, 03, 05~08 (올리기, 화면 읽기, 표시, 단계 안내, 진행 표시, 화면 바뀜 감지)
- FR-09~11, 13~17 (조건 확인, 길 벗어남, 다시 길 찾기, 되묻기, 요약 화면, 음성, 다국어, 기록)
- iframe과 트리 메뉴(학사행정시스템) 대응
