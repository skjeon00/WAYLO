#!/usr/bin/env bash
# EC2에서 실행한다. 미리 server 폴더를 ~/waylo/server 로 올리고, ~/waylo/server/.env 를 채워 둔다.
#   bash ~/waylo/server/deploy/setup.sh
set -euo pipefail
cd ~/waylo

if [ ! -f server/.env ]; then
  echo "server/.env 가 없습니다. server/.env.example 을 복사해서 값을 채우세요."; exit 1
fi
chmod 600 server/.env

# 파이썬 준비 (Amazon Linux 2023 / Ubuntu)
if command -v dnf >/dev/null; then sudo dnf install -y python3 python3-pip
elif command -v apt-get >/dev/null; then sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-pip
fi
python3 -m venv server/.venv
server/.venv/bin/pip install -q --upgrade pip
server/.venv/bin/pip install -q -r server/requirements.txt

# DB 연결 확인: 테이블을 만들고 한글 한 줄을 넣었다 지운다
set -a; . server/.env; set +a
server/.venv/bin/python -m server.check_db

# 서비스 등록 (재부팅해도 자동 시작)
sudo tee /etc/systemd/system/waylo.service >/dev/null <<UNIT
[Unit]
Description=Waylo collection server
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$HOME/waylo
EnvironmentFile=$HOME/waylo/server/.env
ExecStart=$HOME/waylo/server/.venv/bin/uvicorn server.app:app --host 0.0.0.0 --port 80
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now waylo
sleep 2
curl -s http://127.0.0.1/v1/health && echo && echo "서버가 떴습니다 (80 포트)."
