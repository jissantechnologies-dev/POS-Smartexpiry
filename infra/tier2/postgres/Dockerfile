# Postgres 17 with pgBackRest (Phase 11): nightly backups and WAL archiving to Cloudflare R2 / S3,
# or to a local volume. Configuration is entirely PGBACKREST_* environment variables (compose.yml).
FROM postgres:17-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest /tmp/pgbackrest \
 && chown -R postgres:postgres /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest /tmp/pgbackrest
COPY --chmod=0755 init/ /docker-entrypoint-initdb.d/
