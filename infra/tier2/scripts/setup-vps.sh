#!/usr/bin/env bash
# One-time setup of a Tier 2 server (Ubuntu 24.04 LTS, Indian region, 4 vCPU / 8 GB). Run as root:
#   sudo bash infra/tier2/scripts/setup-vps.sh
# Idempotent: safe to run again. Runbook: docs/runbooks/tier2-setup.md
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)." >&2; exit 1; }
APP_DIR=/opt/smartexpiry
DEPLOY_USER=deploy
here=$(cd "$(dirname "$0")/.." && pwd)

echo "==> Time zone, updates, firewall"
timedatectl set-timezone Asia/Kolkata
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq ca-certificates curl ufw unattended-upgrades fail2ban openssl
dpkg-reconfigure -f noninteractive unattended-upgrades
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo "==> SSH: keys only, no root login"
cat > /etc/ssh/sshd_config.d/90-smartexpiry.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
systemctl reload ssh || systemctl reload sshd || true

echo "==> Docker"
if ! command -v docker > /dev/null; then curl -fsSL https://get.docker.com | sh; fi
cat > /etc/docker/daemon.json <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "5" }, "live-restore": true }
EOF
systemctl restart docker

echo "==> Deploy user (the CD pipeline signs in as $DEPLOY_USER with its own SSH key)"
id "$DEPLOY_USER" > /dev/null 2>&1 || useradd -m -s /bin/bash "$DEPLOY_USER"
usermod -aG docker "$DEPLOY_USER"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh"
touch "/home/$DEPLOY_USER/.ssh/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"; chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"

echo "==> $APP_DIR"
install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR" "$APP_DIR/drills"
if [ "$here" != "$APP_DIR" ]; then cp -r "$here"/. "$APP_DIR"/; chown -R "$DEPLOY_USER:$DEPLOY_USER" "$APP_DIR"; fi
install -d -m 755 /var/lib/node_exporter/textfile
chown "$DEPLOY_USER" /var/lib/node_exporter/textfile

env_file="$APP_DIR/.env"
if [ ! -f "$env_file" ]; then cp "$APP_DIR/.env.example" "$env_file"; fi
chmod 600 "$env_file"; chown "$DEPLOY_USER:$DEPLOY_USER" "$env_file"
if [ ! -f "$APP_DIR/backup.env" ]; then cp "$APP_DIR/backup.env.example" "$APP_DIR/backup.env"; fi
chmod 600 "$APP_DIR/backup.env"; chown "$DEPLOY_USER:$DEPLOY_USER" "$APP_DIR/backup.env"
for key in POSTGRES_PASSWORD APP_DB_PASSWORD MONITOR_DB_PASSWORD REDIS_PASSWORD JWT_SECRET METRICS_TOKEN GRAFANA_ADMIN_PASSWORD PGBACKREST_CIPHER_PASS; do
  if grep -qE "^${key}=$" "$env_file"; then
    sed -i -E "s|^${key}=$|${key}=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 40)|" "$env_file"
    echo "   generated $key"
  fi
done

echo "==> Timers: nightly diff backup, weekly full, monthly restore drill"
unit() { # name, schedule, command
  cat > "/etc/systemd/system/smartexpiry-$1.service" <<EOF
[Unit]
Description=SmartExpiry $1
After=docker.service
[Service]
Type=oneshot
User=$DEPLOY_USER
WorkingDirectory=$APP_DIR
ExecStart=$3
EOF
  cat > "/etc/systemd/system/smartexpiry-$1.timer" <<EOF
[Unit]
Description=SmartExpiry $1
[Timer]
OnCalendar=$2
Persistent=true
RandomizedDelaySec=300
[Install]
WantedBy=timers.target
EOF
}
unit backup-diff "Mon..Sat *-*-* 01:30:00" "/bin/bash $APP_DIR/scripts/backup.sh diff"
unit backup-full "Sun *-*-* 01:30:00" "/bin/bash $APP_DIR/scripts/backup.sh full"
unit restore-drill "*-*-01 03:30:00" "/bin/bash $APP_DIR/scripts/restore-drill.sh"
systemctl daemon-reload
systemctl enable --now smartexpiry-backup-diff.timer smartexpiry-backup-full.timer smartexpiry-restore-drill.timer

cat <<EOF

Done. Next (docs/runbooks/tier2-setup.md):
  1. Edit $env_file (SITE_ADDRESS, ACME_EMAIL, SUPERADMIN_*, providers) and $APP_DIR/backup.env (R2 bucket and keys).
  2. Copy PGBACKREST_CIPHER_PASS from it into your password manager. Backups can't be restored without it.
  3. Add the CD pipeline's public key to /home/$DEPLOY_USER/.ssh/authorized_keys.
  4. Point DNS for SITE_ADDRESS at this server, then run the "Deploy Tier 2" workflow (or scripts/deploy.sh <tag>).
  5. After the first deploy: sudo -u $DEPLOY_USER $APP_DIR/scripts/backup.sh full
EOF
