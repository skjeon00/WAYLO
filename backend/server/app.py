"""Waylo 수집 서버. 동의한 사용자의 확장이 보내는 익명 기록을 받는다.

받는 것: 단계 번호, 판정, 점수, 사이트 주소(host), 안내문의 목표 문구, 사용자가 누른 메뉴 이름.
받지 않는 것: 화면 내용, 입력값, 잘못 누른 요소의 글자, 계정 정보.

실행: uvicorn server.app:app --host 0.0.0.0 --port 8000
"""
import os
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import analyze as analyzer
from . import db

INGEST_KEY = os.environ.get('WAYLO_INGEST_KEY', '')
ADMIN_KEY = os.environ.get('WAYLO_ADMIN_KEY', '')
TYPES = {'start', 'hit', 'miss', 'skip', 'manual_move', 'done'}

app = FastAPI(title='Waylo')
# 확장(chrome-extension://...)에서 부르므로 출처 제한 대신 키와 입력 검증으로 막는다.
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['GET', 'POST'], allow_headers=['*'])
db.init()


class Event(BaseModel):
    t: int
    type: str = Field(max_length=20)
    step: Optional[int] = None
    tier: Optional[str] = Field(default=None, max_length=10)
    rank: Optional[int] = None
    score: Optional[float] = None
    host: Optional[str] = Field(default=None, max_length=120)
    target: Optional[str] = Field(default=None, max_length=80)
    label: Optional[str] = Field(default=None, max_length=80)
    extra: Optional[str] = Field(default=None, max_length=200)


class Batch(BaseModel):
    client_id: str = Field(min_length=8, max_length=40)
    events: List[Event] = Field(max_length=200)


@app.get('/v1/health')
def health():
    con = db.connect()
    try:
        cur = con.cursor()
        cur.execute('SELECT COUNT(*) FROM pairs')
        return {'ok': True, 'db': 'mysql' if db.IS_MYSQL else 'sqlite', 'pairs': cur.fetchone()[0]}
    finally:
        con.close()


@app.post('/v1/events')
def ingest(batch: Batch, x_waylo_key: str = Header(default='')):
    if INGEST_KEY and x_waylo_key != INGEST_KEY:
        raise HTTPException(401, 'bad key')
    now = datetime.now(timezone.utc).isoformat(timespec='seconds')
    events = [e for e in batch.events if e.type in TYPES]
    con = db.connect()
    try:
        cur = con.cursor()
        for e in events:
            cur.execute(db.sql(
                'INSERT INTO events (received_at, client_id, t, type, step, tier, rank_, score, host, target, label, extra) '
                'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)'),
                (now, batch.client_id, e.t, e.type, e.step, e.tier, e.rank, e.score, e.host, e.target, e.label, e.extra))
            if e.type == 'hit' and e.target and e.label:
                cur.execute(db.sql(
                    'INSERT INTO pairs (received_at, client_id, host, target, label, tier, rank_, score) '
                    'VALUES (%s,%s,%s,%s,%s,%s,%s,%s)'),
                    (now, batch.client_id, e.host, e.target, e.label, e.tier, e.rank, e.score))
        con.commit()
    finally:
        con.close()
    return {'stored': len(events)}


class Notice(BaseModel):
    text: Optional[str] = Field(default=None, max_length=130_000)
    pdf: Optional[str] = Field(default=None, max_length=14_500_000)   # base64
    paths: List[List[str]] = Field(default_factory=list, max_length=60)


@app.post('/v1/analyze')
def analyze(notice: Notice, request: Request):
    """안내문을 절차와 단계로 나눈다. 키 없이 부를 수 있으므로 크기와 횟수로 막는다."""
    ip = request.client.host if request.client else '?'
    try:
        return analyzer.analyze(notice.text, notice.pdf, notice.paths, ip)
    except analyzer.Refused as e:
        raise HTTPException(e.status, e.why)


class Question(BaseModel):
    q: str = ''


@app.post('/v1/find')
def find(body: Question, request: Request):
    """질문 한 줄로 신청 방법을 찾아 안내문 글로 돌려준다 (확장이 그 글을 /v1/analyze 로 다시 보낸다)."""
    try:
        return analyzer.find(body.q, request.client.host if request.client else '?')
    except analyzer.Refused as e:
        raise HTTPException(e.status, e.why)


class PickCand(BaseModel):
    label: str = Field(default='', max_length=80)
    parents: List[str] = Field(default_factory=list, max_length=4)


class PickBody(BaseModel):
    step: str = Field(default='', max_length=300)
    goal: str = Field(default='', max_length=300)
    prev: List[str] = Field(default_factory=list, max_length=8)
    host: str = Field(default='', max_length=120)
    cands: List[PickCand] = Field(default_factory=list, max_length=250)


@app.post('/v1/pick')
def pick(body: PickBody, request: Request):
    """확장이 확신하지 못할 때: 단계 문구와 화면의 버튼·메뉴 이름을 받아 누를 항목의 번호를 고른다. 입력값·본문은 받지 않는다."""
    try:
        return analyzer.pick(body.step, body.goal, body.prev, body.host, [c.model_dump() for c in body.cands], request.client.host if request.client else '?')
    except analyzer.Refused as e:
        raise HTTPException(e.status, e.why)


def _admin(key):
    if not ADMIN_KEY or key != ADMIN_KEY:
        raise HTTPException(401, 'bad key')


@app.get('/v1/pairs')
def pairs(x_admin_key: str = Header(default='')):
    """모델 재학습용: 사용자가 실제로 누른 (안내문 문구, 메뉴) 쌍"""
    _admin(x_admin_key)
    con = db.connect()
    try:
        cur = con.cursor()
        cur.execute('SELECT host, target, label, COUNT(*) FROM pairs GROUP BY host, target, label ORDER BY COUNT(*) DESC')
        return [{'host': r[0], 'target': r[1], 'label': r[2], 'n': r[3]} for r in cur.fetchall()]
    finally:
        con.close()


@app.get('/v1/sessions')
def sessions(x_admin_key: str = Header(default='')):
    """실험 집계용: 사용자별 맞게 누름/잘못 누름/수동 이동 횟수"""
    _admin(x_admin_key)
    con = db.connect()
    try:
        cur = con.cursor()
        cur.execute("SELECT client_id, "
                    "SUM(CASE WHEN type='hit' THEN 1 ELSE 0 END), SUM(CASE WHEN type='miss' THEN 1 ELSE 0 END), "
                    "SUM(CASE WHEN type='manual_move' THEN 1 ELSE 0 END), SUM(CASE WHEN type='done' THEN 1 ELSE 0 END), "
                    "MIN(t), MAX(t) FROM events GROUP BY client_id")
        return [{'client_id': r[0], 'hit': int(r[1]), 'miss': int(r[2]), 'manual_move': int(r[3]), 'done': int(r[4]),
                 'first_t': r[5], 'last_t': r[6]} for r in cur.fetchall()]
    finally:
        con.close()
