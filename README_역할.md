# 백엔드 (수집 서버 + AWS)

담당: 강유민

크롬 확장에서 보내는 사용 기록을 받아서 DB에 저장하는 서버입니다.
확장이 DB에 바로 붙으면 DB 계정 정보가 확장 안에 들어가야 해서, 중간에 API 서버를 두는 구조로 만들었습니다.

```
크롬 확장  →  EC2 (FastAPI, t3.micro)  →  RDS (MySQL)
```

## 폴더 구성

**server/**
- `app.py` : API 서버
  - `POST /v1/events` 확장이 보내는 기록 받기
  - `GET /v1/pairs` 안내문 문구랑 실제로 누른 메뉴 짝 조회 (관리자 키 필요)
  - `GET /v1/sessions` 사용자별 맞게 누름/잘못 누름 횟수 집계 (관리자 키 필요)
  - `GET /v1/health` 서버랑 DB 살아있는지 확인
- `db.py` : DB 연결, 테이블 정의. `DB_HOST`가 있으면 RDS(MySQL)에 붙고, 없으면 로컬 SQLite로 돌아감
- `check_db.py` : DB 연결 테스트. 테이블 만들고 한글 한 줄 넣었다가 지워서 안 깨지는지 봄
- `deploy/setup.sh` : EC2에서 한 번 돌리면 파이썬 설치, 패키지 설치, DB 확인, 서비스 등록까지 해줌
- `requirements.txt` : 파이썬 패키지 목록
- `.env.example` : 설정 파일 양식. 실제 값은 EC2에 있는 `.env`에만 넣고 깃에는 안 올림

**extension/**
- `background.js` : 확장 백그라운드 스크립트
  - 페이지 안에 iframe이 여러 개 있으면 제일 잘 찾은 곳에만 박스 띄우기
  - 사용자가 단계를 앞질러 가면 현재 단계 맞춰주기
  - 안내한 곳 말고 다른 데 눌러서 화면이 바뀌면 길 벗어남으로 처리
  - 서버로 기록 보내기

**tests/**
- `live_send.js` : 확장 → 서버 → DB까지 기록이 실제로 들어가는지 확인
  - 확장 쪽 파일(`extension/lib/parser.js`, `tests/harness.js`)이 있어야 돌아감

## 로컬에서 실행

```
python -m venv server/.venv
server/.venv/Scripts/python -m pip install -r server/requirements.txt
server/.venv/Scripts/python -m uvicorn server.app:app --port 8000
```

`.env` 없이 실행하면 RDS 대신 로컬 `waylo.db`(SQLite)에 저장됩니다.

## 개인정보 관련

사이드패널에서 "기록 보내기"를 켠 사용자만 전송됩니다.

- 보내는 것: 단계 번호, 맞음/틀림 판정, 점수, 사이트 주소(host), 안내문 목표 문구, 사용자가 누른 메뉴 이름
- 안 보내는 것: 화면 내용, 입력한 값, 잘못 누른 곳의 글자, 계정 정보

## 진행 상황

- [x] 수집 API 서버 (FastAPI)
- [x] DB 연결 (RDS MySQL / 로컬 SQLite)
- [x] EC2 배포 스크립트 (systemd 등록해서 재부팅해도 자동 실행)
- [ ] 고정 IP 연결
- [ ] HTTPS 적용
