# Backup and restore

## What protects the data

| | Tier 1 (demo) | Tier 2 |
|---|---|---|
| Continuous | Neon's point-in-time restore (history window of the Neon plan) | Every WAL segment is archived as it fills, and at least every **15 minutes** (`archive_timeout=900`) |
| Full copies | Neon | Weekly full (Sunday 01:30 IST), nightly differential (01:30 IST) |
| Where | Neon | Cloudflare R2, encrypted (AES-256) with `PGBACKREST_CIPHER_PASS`, compressed (zstd) |
| Kept | Neon plan | 4 full backups (about a month), with all WAL in between |
| Target | Best effort | RPO 15 min, RTO 4 h |
| Proven by | — | Monthly restore drill (1st of the month, 03:30 IST) and every CI run on `main` |

Redis holds only queues and rate-limit counters. Losing it loses queued work (the DB sweepers re-queue imports and outbox events), not data.

## Is it working?

```bash
cd /opt/smartexpiry
docker compose exec -u postgres postgres pgbackrest info     # newest backup, status: ok
docker compose exec -u postgres postgres pgbackrest check    # archiving works end to end
ls -t drills/ | head -3                                       # recent drill reports
systemctl list-timers 'smartexpiry-*'
```

Grafana alerts:
- **BackupStale**: no backup in 26 h.
- **WalArchivingFailing** / **WalArchiveStale**: the RPO is at risk.

## The monthly drill

The `smartexpiry-restore-drill` timer runs `scripts/restore-drill.sh`:

1. It restores the newest backup plus all archived WAL into a throwaway container. Archiving is off there and it has no network, so production can't be touched.
2. It checks the copy: migrations, row-level security policies, the runtime role without BYPASSRLS, and an exact checksum of the audit log against production.
3. It writes `drills/restore-drill-<date>.md` with the measured RTO and how far behind production the copy was.

Read the report; if it says FAIL, treat it as an incident. Example: [first drill](../drills/2026-12-04-local-restore-drill.md).

Run one by hand any time: `bash scripts/restore-drill.sh` (add `--keep` to look around in the copy).

## Restore production (disaster)

Use this when data is lost or corrupted: a bad migration, a destructive mistake, a dead disk. **Decide the target first**: the latest point, or just before the mistake. Find the mistake's time in the audit log (portal → Audit log) or the API logs.

1. **Try it on a copy first** (production keeps running):
   ```bash
   bash scripts/restore-drill.sh --time "2026-12-03 14:29:00+05:30" --keep
   docker exec -it -u postgres smartexpiry-tier2-restore-drill psql -U smartexpiry -d smartexpiry
   ```
   Check the data you care about is there, then `docker rm -f smartexpiry-tier2-restore-drill`.
2. **Stop writes:**
   ```bash
   docker compose stop caddy api worker
   ```
   Tills switch to offline billing and keep their bills.
3. **Restore in place:**
   ```bash
   docker compose stop postgres
   docker compose run --rm --no-deps -u postgres --entrypoint bash postgres -c \
     "pgbackrest --stanza=main --delta --type=time --target='2026-12-03 14:29:00+05:30' --target-action=promote restore"
   docker compose up -d postgres
   ```
   For the latest point, drop `--type`, `--target` and `--target-action`.
4. **Check before reopening:**
   ```bash
   docker compose logs postgres | tail
   ```
   It should end with "database system is ready to accept connections". Look at the data you lost.
5. **Reopen:**
   ```bash
   docker compose up -d
   ```
   Tills sync their offline bills; bills made after the restore point but before the outage are re-sent by the tills that made them.
6. **Take a fresh full backup:**
   ```bash
   bash scripts/backup.sh full
   ```
   A restore starts a new timeline.

**Lost the whole server:**
1. Build a new one ([tier2-setup.md](tier2-setup.md)) with the same `PGBACKREST_CIPHER_PASS` and `backup.env`.
2. Before the first deploy, start only Postgres: `docker compose up -d postgres`. Then run step 3 above with `--delta` removed.
3. Then deploy as usual.
4. Point DNS at the new server.

**Tier 1 (Neon):** Neon console → Branches → *Restore* to a time. Then redeploy the API so it reconnects.

## When something fails

### Backup fails

`journalctl -u smartexpiry-backup-diff -n 50`. Common causes:
- R2 keys expired or the bucket was renamed (`backup.env`).
- The disk is full (`df -h`; the local spool is in the `pgbackrest` volume).
- The stanza doesn't match after a database rebuild: `pgbackrest stanza-upgrade`.

Run `bash scripts/backup.sh full` once it's fixed.

### Archiving fails

Postgres keeps every WAL segment it couldn't archive, so **the disk fills** if this lasts.

1. `docker compose exec -u postgres postgres pgbackrest check` shows the error, usually R2 credentials or network.
2. Fix it; Postgres retries by itself.
3. If the disk is nearly full and R2 can't be fixed quickly, raise an incident. Don't delete WAL files by hand.

## Keys

- `PGBACKREST_CIPHER_PASS` must also be in the password manager. It never changes for an existing repository; a new key means a new repository and a new full backup.
- The R2 token can be rotated any time ([secrets-rotation.md](secrets-rotation.md)).
