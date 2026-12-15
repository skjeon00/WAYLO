"""python -m server.check_db — DB에 붙어서 테이블을 만들고 한 줄 넣었다 지워 본다. 서버에 올린 직후 한 번 돌린다."""
from . import db

db.init()
con = db.connect()
cur = con.cursor()
cur.execute(db.sql('INSERT INTO pairs (received_at, client_id, host, target, label) VALUES (%s,%s,%s,%s,%s)'),
            ('check', 'check-db-script', 'example.test', '장학금 신청', '장학복지'))
cur.execute(db.sql('SELECT target, label FROM pairs WHERE client_id=%s'), ('check-db-script',))
row = cur.fetchone()
cur.execute(db.sql('DELETE FROM pairs WHERE client_id=%s'), ('check-db-script',))
con.commit()
con.close()
print('DB:', 'MySQL ' + db.HOST if db.IS_MYSQL else 'SQLite')
print('한글 왕복:', row, '-> 정상' if tuple(row) == ('장학금 신청', '장학복지') else '-> 깨짐')
