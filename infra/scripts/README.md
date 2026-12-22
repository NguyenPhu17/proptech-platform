# PostgreSQL Backup & Restore (MinIO/S3)

Automated backup and Disaster Recovery (DR) scripts for PostgreSQL using `pg_dump`, `gzip`, and MinIO (`mc`).

All operations execute via `docker compose exec -T ...`, so:
- They work identically for both **Production** (`docker-compose.prod.yml`, where `postgres` and `minio` sit on an isolated `internal` Docker network) and **Development** (`docker-compose.dev.yml`).
- No `pg_dump`, `psql`, or `mc` client binaries are required on the host.
- No TTY is required (`-T`), making them safe for Cron.
- No passwords or keys are hardcoded in scripts or crontab; `mc` uses an ephemeral `MC_CONFIG_DIR` inside the `minio` container and reads credentials directly from the container environment.

## Scripts

| File | Purpose |
| :--- | :--- |
| `backup-pg.sh` | Dumps PostgreSQL (`--no-owner --no-acl`), compresses with `gzip`, verifies integrity (`gzip -t`), uploads to MinIO (`MINIO_BACKUP_BUCKET`, auto-created idempotently), verifies remote size, and prunes backups older than `BACKUP_RETENTION_DAYS`. |
| `restore-pg.sh` | Downloads a specified (or latest) `.sql.gz` archive from MinIO, verifies integrity (`gzip -t`), creates a clean target DB, restores with `psql -v ON_ERROR_STOP=1`, and prints the restored table list. |
| `crontab.example` | Sample daily Cron schedule (02:30 UTC) protected by `flock` to avoid overlapping runs. |

## Environment Variables

Configure these in `.env` (see `.env.example`) or export them in the environment:

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `POSTGRES_USER` | Yes | — | PostgreSQL username used by `pg_dump` / `psql`. |
| `POSTGRES_DB` | Yes | — | Primary application database name. |
| `MINIO_BACKUP_BUCKET` | No | `proptech-backups` | MinIO bucket storing `.sql.gz` backups. |
| `BACKUP_RETENTION_DAYS` | No | `14` | Delete backups for `POSTGRES_DB` older than this many days. |
| `COMPOSE_FILE` | No | Auto-detect | Explicitly select `docker-compose.prod.yml` or `docker-compose.dev.yml`. |
| `ENV_FILE` | No | `<repo>/.env` | Path to `.env` file loaded safely without executing shell code. |

> **Auto-detection:** If `COMPOSE_FILE` / `--compose-file` is omitted, the scripts check `docker-compose.prod.yml` first and fall back to `docker-compose.dev.yml` for a running stack containing both `postgres` and `minio`.

## Manual Backup

```bash
# Auto-detect running stack
./infra/scripts/backup-pg.sh

# Explicitly target production stack
./infra/scripts/backup-pg.sh --compose-file docker-compose.prod.yml --env-file .env

# Override bucket or retention for a one-off run
./infra/scripts/backup-pg.sh --bucket proptech-backups --retention-days 30
```

Backup files are named using UTC timestamps:

```text
proptech_<POSTGRES_DB>_YYYYMMDDTHHMMSSZ.sql.gz
```

## Installing Daily Cron Backup

1. Ensure the scripts are executable:
   ```bash
   chmod +x infra/scripts/backup-pg.sh infra/scripts/restore-pg.sh
   ```
2. Create the log file with appropriate permissions:
   ```bash
   sudo touch /var/log/proptech-backup.log
   sudo chown "$(whoami):$(whoami)" /var/log/proptech-backup.log
   ```
3. Edit `crontab -e` using [`crontab.example`](./crontab.example) as a template (adjust `/opt/proptech-platform` to your deployment path).
4. Recommended: configure `/etc/logrotate.d/proptech-backup` to rotate `/var/log/proptech-backup.log` weekly.

## Disaster Recovery (DR) Drill & Restore

### 1. Restore into a clean test database (recommended)

```bash
# Automatically picks the latest .sql.gz backup in MINIO_BACKUP_BUCKET
./infra/scripts/restore-pg.sh --target-db proptech_restore_test

# Restore a specific backup file
./infra/scripts/restore-pg.sh --target-db proptech_restore_test --backup-file proptech_proptech_dev_20261222T105000Z.sql.gz

# Recreate the test DB if it already exists from a previous drill
./infra/scripts/restore-pg.sh --target-db proptech_restore_test --drop-existing
```

### 2. Verify restored schema and row counts

```bash
COMPOSE_FILE=docker-compose.prod.yml # or docker-compose.dev.yml
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  psql -U "$POSTGRES_USER" -d proptech_restore_test \
  -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name;"
```

### 3. Clean up the test database after the drill

```bash
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  dropdb --if-exists -U "$POSTGRES_USER" proptech_restore_test
```

### 4. Emergency overwrite of the active database

`restore-pg.sh` refuses to overwrite `${POSTGRES_DB}` by default. In a real Disaster Recovery incident:

1. Stop the `backend` service first so no writes occur during restore (`docker compose -f docker-compose.prod.yml stop backend`).
2. Run restore with explicit `--force`:
   ```bash
   ./infra/scripts/restore-pg.sh \
     --compose-file docker-compose.prod.yml \
     --target-db "$POSTGRES_DB" \
     --backup-file <backup_filename>.sql.gz \
     --force
   ```
3. Restart `backend` (`docker compose -f docker-compose.prod.yml start backend`) and verify `GET /api/health`.
