# Tier 2 server setup

A new shared VPS for retailers. About an hour, most of it waiting for DNS and the first image pull.

## What you need

- A VPS in an Indian region: Ubuntu 24.04 LTS, 4 vCPU, 8 GB RAM, 80 GB SSD or more. Mumbai or Hyderabad keeps data in India (DPDP, design §4).
- A hostname for the portal, e.g. `app.smartexpiry.in`, with DNS you control.
- A Cloudflare R2 bucket for backups and an API token limited to that bucket (Object Read & Write).
- A password manager entry to hold this server's backup encryption key.
- For shoppers to sign in: an MSG91 account with DLT-registered templates (design §10). Staff sign-in works without it.

## 1. Prepare the server

```bash
ssh root@<server>
git clone https://github.com/jissantechnologies-dev/POS-Smartexpiry.git /tmp/se   # or copy infra/tier2 across
bash /tmp/se/infra/tier2/scripts/setup-vps.sh
```

The script sets the time zone to IST, turns on automatic security updates, and allows only SSH, 80 and 443 through the firewall. It turns off SSH passwords and root login. It installs Docker, creates the `deploy` user that the pipeline signs in as, and copies everything to `/opt/smartexpiry`. It generates every secret in `.env`, and installs timers for nightly backups and the monthly restore drill.

Before closing the root session, check you can sign in as a sudo user with your SSH key: root login is now off.

## 2. Fill in the settings

```bash
sudo -u deploy nano /opt/smartexpiry/.env          # SITE_ADDRESS, ACME_EMAIL, SUPERADMIN_*, MSG91, SMTP
sudo -u deploy nano /opt/smartexpiry/backup.env    # R2 endpoint, bucket and keys
```

Copy `PGBACKREST_CIPHER_PASS` from `.env` into the password manager now. Backups are encrypted with it; without it they can't be restored, even by us.

## 3. DNS and the pipeline

1. Point an A record for `SITE_ADDRESS` at the server. Caddy gets the certificate on first start.
2. On GitHub, create the environment `tier2` (Settings → Environments), add yourself as a required reviewer, and add the secrets listed at the top of `.github/workflows/deploy-tier2.yml`.
3. Generate a key pair for the pipeline and put the public half in `/home/deploy/.ssh/authorized_keys`.

## 4. First deploy

Run **Deploy Tier 2** from the Actions tab with the latest `sha-…` tag from CI. When it finishes:

```bash
ssh deploy@<server>
cd /opt/smartexpiry
docker compose logs migrate        # "Created Super Admin …" and, if you left SUPERADMIN_PASSWORD empty, the password
bash scripts/backup.sh full         # the first full backup; the timers take over from here
```

Sign in at `https://<SITE_ADDRESS>` as the Super Admin and change the password.

## 5. Monitoring

```bash
docker compose --profile monitoring up -d
```

From your laptop: `ssh -L 3001:127.0.0.1:3001 -L 3002:127.0.0.1:3002 deploy@<server>`, then:

- Grafana at http://localhost:3001 (admin / `GRAFANA_ADMIN_PASSWORD`): dashboard **SmartExpiry · Tier 2 overview**. Add a contact point (email or Telegram) under Alerting so the alert rules reach someone.
- Uptime Kuma at http://localhost:3002: add an HTTPS monitor on `https://<SITE_ADDRESS>/api/v1/health`. Better still, add the same check from an outside service, so you hear about it if the whole server goes down.

## Done when

- `https://<SITE_ADDRESS>/api/v1/health` answers `"status":"ok"` with the deployed build.
- `docker compose exec -u postgres postgres pgbackrest info` shows a full backup and `status: ok`.
- `systemctl list-timers 'smartexpiry-*'` lists three timers.
- Grafana shows two API replicas up.
