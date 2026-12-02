#!/bin/sh
# Runtime role for the API. Not a superuser and not BYPASSRLS, so row-level
# security policies apply to every query it makes. Migrations grant it table rights.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
CREATE ROLE smartexpiry_app LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO smartexpiry_app;
CREATE DATABASE smartexpiry_test OWNER ${POSTGRES_USER};
GRANT CONNECT ON DATABASE smartexpiry_test TO smartexpiry_app;
SQL
