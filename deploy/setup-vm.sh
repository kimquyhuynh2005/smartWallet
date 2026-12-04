#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu 22.04/24.04 VM: Docker, 2 GB swap (image builds need it), daily DB backup.
# Run from the cloned repo:  bash deploy/setup-vm.sh
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi

if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

sudo timedatectl set-timezone Asia/Ho_Chi_Minh

# keep container logs small on a small disk
echo '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json >/dev/null
sudo systemctl restart docker

# daily 03:00 Postgres dump into ~/backups, 14 days kept
mkdir -p "$HOME/backups"
cat > "$HOME/backup-smartwallet.sh" <<SCRIPT
#!/usr/bin/env bash
set -euo pipefail
cd "$REPO"
docker compose -f deploy/docker-compose.prod.yml --env-file .env.production exec -T postgres \
  sh -c 'pg_dump -U "\$POSTGRES_USER" "\$POSTGRES_DB"' | gzip > "$HOME/backups/smartwallet-\$(date +%F).sql.gz"
find "$HOME/backups" -name 'smartwallet-*.sql.gz' -mtime +14 -delete
SCRIPT
chmod +x "$HOME/backup-smartwallet.sh"
( crontab -l 2>/dev/null | grep -v backup-smartwallet.sh || true; echo "0 3 * * * $HOME/backup-smartwallet.sh" ) | crontab -

echo
echo "Done. Log out and SSH in again (docker group), then:"
echo "  cp deploy/production.env.example .env.production && nano .env.production"
echo "  docker compose -f deploy/docker-compose.prod.yml --env-file .env.production up -d --build"
