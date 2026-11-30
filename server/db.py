"""DB 연결. 운영은 RDS(MySQL), 로컬 시험은 SQLite. SQL은 %s 자리표시로 쓰고 SQLite일 때 ?로 바꾼다."""
import os
import sqlite3

HOST = os.environ.get('DB_HOST', '').strip()
IS_MYSQL = bool(HOST)
NAME = os.environ.get('DB_NAME', 'waylo')
ID = 'BIGINT AUTO_INCREMENT PRIMARY KEY' if IS_MYSQL else 'INTEGER PRIMARY KEY AUTOINCREMENT'

SCHEMA = [
    f"""CREATE TABLE IF NOT EXISTS events (
        id {ID},
        received_at VARCHAR(32) NOT NULL,
        client_id VARCHAR(40) NOT NULL,
        t BIGINT NOT NULL,
        type VARCHAR(20) NOT NULL,
        step INT NULL,
        tier VARCHAR(10) NULL,
        rank_ INT NULL,
        score DOUBLE NULL,
        host VARCHAR(120) NULL,
        target VARCHAR(80) NULL,
        label VARCHAR(80) NULL,
        extra VARCHAR(200) NULL
    )""",
    f"""CREATE TABLE IF NOT EXISTS pairs (
        id {ID},
        received_at VARCHAR(32) NOT NULL,
        client_id VARCHAR(40) NOT NULL,
        host VARCHAR(120) NULL,
        target VARCHAR(80) NOT NULL,
        label VARCHAR(80) NOT NULL,
        tier VARCHAR(10) NULL,
        rank_ INT NULL,
        score DOUBLE NULL
    )""",
]


def _mysql(database=None):
    import pymysql
    return pymysql.connect(
        host=HOST, port=int(os.environ.get('DB_PORT', 3306)),
        user=os.environ['DB_USER'], password=os.environ['DB_PASSWORD'],
        database=database, charset='utf8mb4', connect_timeout=5, autocommit=False)


def connect():
    if IS_MYSQL:
        return _mysql(NAME)
    return sqlite3.connect(os.environ.get('WAYLO_SQLITE', 'waylo.db'))


def sql(text):
    return text if IS_MYSQL else text.replace('%s', '?')


def init():
    if IS_MYSQL:
        if not NAME.replace('_', '').isalnum():
            raise ValueError('DB_NAME은 영문, 숫자, 밑줄만 쓸 수 있습니다')
        con = _mysql()
        with con.cursor() as cur:
            cur.execute(f'CREATE DATABASE IF NOT EXISTS `{NAME}` CHARACTER SET utf8mb4')
        con.commit()
        con.close()
    con = connect()
    cur = con.cursor()
    for ddl in SCHEMA:
        cur.execute(ddl)
    con.commit()
    con.close()
