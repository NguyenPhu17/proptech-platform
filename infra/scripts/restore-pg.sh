#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env}"
CLI_COMPOSE_FILE=""
CLI_BUCKET=""
TARGET_DB=""
BACKUP_FILE=""
FORCE=false
DROP_EXISTING=false
WORK_DIR=""

log() {
  local level="$1"
  shift
  printf '[%s] [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$*"
}

log_err() {
  local level="$1"
  shift
  printf '[%s] [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$*" >&2
}

cleanup() {
  local exit_code=$?
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
  if [[ $exit_code -ne 0 ]]; then
    log_err "ERROR" "Restore failed (exit code ${exit_code}). Temporary files cleaned up."
  fi
  exit "$exit_code"
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: restore-pg.sh --target-db <db_name> [OPTIONS]

Download a PostgreSQL backup (.sql.gz) from MinIO, validate gzip integrity,
restore it into a target PostgreSQL database, and list restored tables.

Required:
  --target-db <db_name>     Target database name to restore into

Options:
  --backup-file <filename>  Specific backup filename in MinIO (defaults to latest .sql.gz)
  --compose-file <path>     Docker Compose file (overrides COMPOSE_FILE / auto-detect)
  --env-file <path>         Environment file to load safely (default: <repo>/.env)
  --bucket <name>           Source MinIO backup bucket (overrides MINIO_BACKUP_BUCKET)
  --drop-existing           Drop and recreate target DB if it already exists
  --force                   Allow overwriting active POSTGRES_DB (implies --drop-existing)
  -h, --help                Show this help message
EOF
}

trim() {
  local val="$1"
  val="${val#"${val%%[![:space:]]*}"}"
  val="${val%"${val##*[![:space:]]}"}"
  printf '%s' "$val"
}

load_env_file() {
  local file="$1"
  [[ -f "$file" ]] || return 0

  local line key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="$(trim "$line")"
    [[ -z "$line" || "${line:0:1}" == "#" ]] && continue
    if [[ "$line" == export\ * ]]; then
      line="$(trim "${line#export }")"
    fi
    [[ "$line" == *=* ]] || continue

    key="$(trim "${line%%=*}")"
    val="$(trim "${line#*=}")"

    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ -n "${!key+x}" ]]; then
      continue
    fi

    if [[ "${#val}" -ge 2 ]]; then
      if [[ "${val:0:1}" == '"' && "${val: -1}" == '"' ]]; then
        val="${val:1:${#val}-2}"
      elif [[ "${val:0:1}" == "'" && "${val: -1}" == "'" ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi

    printf -v "$key" '%s' "$val"
    export "$key"
  done < "$file"
}

resolve_path() {
  local path="$1"
  if [[ "$path" == /* ]]; then
    printf '%s' "$path"
  elif [[ -f "$path" ]]; then
    printf '%s/%s' "$(pwd)" "$path"
  else
    printf '%s/%s' "$REPO_ROOT" "$path"
  fi
}

dc() {
  if [[ -f "$ENV_FILE" ]]; then
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
  else
    docker compose -f "$COMPOSE_FILE" "$@"
  fi
}

stack_has_services() {
  local candidate="$1"
  [[ -f "$candidate" ]] || return 1

  local running
  if [[ -f "$ENV_FILE" ]]; then
    running="$(docker compose --env-file "$ENV_FILE" -f "$candidate" ps --services --status running 2>/dev/null || true)"
  else
    running="$(docker compose -f "$candidate" ps --services --status running 2>/dev/null || true)"
  fi

  grep -qx "postgres" <<< "$running" && grep -qx "minio" <<< "$running"
}

resolve_compose_file() {
  if [[ -n "$CLI_COMPOSE_FILE" ]]; then
    COMPOSE_FILE="$(resolve_path "$CLI_COMPOSE_FILE")"
  elif [[ -n "${COMPOSE_FILE:-}" ]]; then
    COMPOSE_FILE="$(resolve_path "$COMPOSE_FILE")"
  else
    if stack_has_services "${REPO_ROOT}/docker-compose.prod.yml"; then
      COMPOSE_FILE="${REPO_ROOT}/docker-compose.prod.yml"
    elif stack_has_services "${REPO_ROOT}/docker-compose.dev.yml"; then
      COMPOSE_FILE="${REPO_ROOT}/docker-compose.dev.yml"
    else
      log_err "ERROR" "Could not auto-detect a running Compose stack with postgres and minio. Specify --compose-file or ensure stack is running (and required env vars are set in ${ENV_FILE})."
      exit 1
    fi
  fi

  if [[ ! -f "$COMPOSE_FILE" ]]; then
    log_err "ERROR" "Compose file not found: ${COMPOSE_FILE}"
    exit 1
  fi
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --target-db)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --target-db"; exit 1; }
        TARGET_DB="$2"
        shift 2
        ;;
      --backup-file)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --backup-file"; exit 1; }
        BACKUP_FILE="$2"
        shift 2
        ;;
      --compose-file)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --compose-file"; exit 1; }
        CLI_COMPOSE_FILE="$2"
        shift 2
        ;;
      --env-file)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --env-file"; exit 1; }
        ENV_FILE="$2"
        shift 2
        ;;
      --bucket)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --bucket"; exit 1; }
        CLI_BUCKET="$2"
        shift 2
        ;;
      --drop-existing)
        DROP_EXISTING=true
        shift
        ;;
      --force)
        FORCE=true
        DROP_EXISTING=true
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        log_err "ERROR" "Unknown argument: $1"
        usage >&2
        exit 1
        ;;
    esac
  done
}

find_latest_backup() {
  local bucket="$1"
  local listing latest

  listing="$(dc exec -T minio sh -c '
    set -eu
    bucket="$1"
    cfg="$(mktemp -d)"
    trap "rm -rf \"$cfg\"" EXIT
    export MC_CONFIG_DIR="$cfg"
    mc alias set backup_target http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
    mc ls --json "backup_target/${bucket}"
  ' sh "$bucket")"

  latest="$(printf '%s\n' "$listing" | awk '
    /"type":"file"/ && /"key":"[^"]*\.sql\.gz"/ {
      lm = ""; key = "";
      if (match($0, /"lastModified":"[^"]+"/)) {
        lm = substr($0, RSTART + 16, RLENGTH - 17);
      }
      if (match($0, /"key":"[^"]+"/)) {
        key = substr($0, RSTART + 7, RLENGTH - 8);
      }
      if (lm != "" && key != "") {
        print lm "\t" key;
      }
    }
  ' | sort -r | head -n 1 | cut -f2-)"

  printf '%s' "$latest"
}

main() {
  local start_epoch end_epoch duration_sec
  start_epoch="$(date -u +%s)"

  parse_args "$@"

  if [[ -z "$TARGET_DB" ]]; then
    log_err "ERROR" "--target-db is required."
    usage >&2
    exit 1
  fi
  if [[ ! "$TARGET_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    log_err "ERROR" "Invalid --target-db identifier: ${TARGET_DB}"
    exit 1
  fi
  if [[ "$TARGET_DB" == "postgres" || "$TARGET_DB" == "template0" || "$TARGET_DB" == "template1" ]]; then
    log_err "ERROR" "Refusing to restore into PostgreSQL system database '${TARGET_DB}'."
    exit 1
  fi

  if [[ -n "$BACKUP_FILE" ]]; then
    if [[ "$BACKUP_FILE" == *"/"* || "$BACKUP_FILE" == *".."* || ! "$BACKUP_FILE" =~ ^[A-Za-z0-9._-]+\.sql\.gz$ ]]; then
      log_err "ERROR" "Invalid --backup-file name (must be a .sql.gz basename without path traversal): ${BACKUP_FILE}"
      exit 1
    fi
  fi

  if [[ "$ENV_FILE" != /* && -f "$ENV_FILE" ]]; then
    ENV_FILE="$(pwd)/${ENV_FILE}"
  elif [[ "$ENV_FILE" != /* ]]; then
    ENV_FILE="${REPO_ROOT}/${ENV_FILE}"
  fi
  load_env_file "$ENV_FILE"

  POSTGRES_USER="${POSTGRES_USER:-}"
  POSTGRES_DB="${POSTGRES_DB:-}"
  MINIO_BACKUP_BUCKET="${CLI_BUCKET:-${MINIO_BACKUP_BUCKET:-proptech-backups}}"

  if [[ -z "$POSTGRES_USER" || -z "$POSTGRES_DB" ]]; then
    log_err "ERROR" "POSTGRES_USER and POSTGRES_DB must be set in the environment or ${ENV_FILE}."
    exit 1
  fi
  if [[ ! "$POSTGRES_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    log_err "ERROR" "Invalid POSTGRES_USER format: ${POSTGRES_USER}"
    exit 1
  fi
  if [[ ! "$MINIO_BACKUP_BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]]; then
    log_err "ERROR" "Invalid MINIO_BACKUP_BUCKET name: ${MINIO_BACKUP_BUCKET}"
    exit 1
  fi

  if [[ "$TARGET_DB" == "$POSTGRES_DB" && "$FORCE" != "true" ]]; then
    log_err "ERROR" "Refusing to overwrite active database '${POSTGRES_DB}'. Use a clean database name (e.g. --target-db proptech_restore_test) or pass --force explicitly if performing disaster recovery."
    exit 1
  fi

  resolve_compose_file

  local running_services
  running_services="$(dc ps --services --status running)"
  if ! grep -qx "postgres" <<< "$running_services"; then
    log_err "ERROR" "Service 'postgres' is not running in ${COMPOSE_FILE}."
    exit 1
  fi
  if ! grep -qx "minio" <<< "$running_services"; then
    log_err "ERROR" "Service 'minio' is not running in ${COMPOSE_FILE}."
    exit 1
  fi

  if [[ -z "$BACKUP_FILE" ]]; then
    log "INFO" "No --backup-file specified; searching for latest .sql.gz in minio://${MINIO_BACKUP_BUCKET}/"
    BACKUP_FILE="$(find_latest_backup "$MINIO_BACKUP_BUCKET")"
    if [[ -z "$BACKUP_FILE" ]]; then
      log_err "ERROR" "No .sql.gz backup files found in bucket '${MINIO_BACKUP_BUCKET}'."
      exit 1
    fi
    log "INFO" "Selected latest backup | file=${BACKUP_FILE}"
  fi

  WORK_DIR="$(mktemp -d)"
  chmod 700 "$WORK_DIR"
  local local_backup="${WORK_DIR}/${BACKUP_FILE}"

  if [[ "$TARGET_DB" == "$POSTGRES_DB" && "$FORCE" == "true" ]]; then
    log "WARN" "--force enabled: active database '${POSTGRES_DB}' WILL be dropped and restored from '${BACKUP_FILE}'."
  fi

  log "INFO" "Starting PostgreSQL restore | compose=${COMPOSE_FILE} source=minio://${MINIO_BACKUP_BUCKET}/${BACKUP_FILE} targetDb=${TARGET_DB}"

  dc exec -T minio sh -c '
    set -eu
    bucket="$1"
    object_name="$2"
    if [ -z "${MINIO_ROOT_USER:-}" ] || [ -z "${MINIO_ROOT_PASSWORD:-}" ]; then
      echo "MINIO_ROOT_USER/MINIO_ROOT_PASSWORD missing inside minio container" >&2
      exit 1
    fi
    cfg="$(mktemp -d)"
    trap "rm -rf \"$cfg\"" EXIT
    export MC_CONFIG_DIR="$cfg"
    mc alias set backup_target http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
    mc cat "backup_target/${bucket}/${object_name}"
  ' sh "$MINIO_BACKUP_BUCKET" "$BACKUP_FILE" > "$local_backup"

  if [[ ! -s "$local_backup" ]]; then
    log_err "ERROR" "Downloaded backup file is empty: ${BACKUP_FILE}"
    exit 1
  fi

  gzip -t "$local_backup"
  local size_bytes size_human
  size_bytes="$(wc -c < "$local_backup" | tr -d ' ')"
  size_human="$(du -h "$local_backup" | awk '{print $1}')"
  log "INFO" "Downloaded backup verified with gzip -t | file=${BACKUP_FILE} sizeBytes=${size_bytes} (${size_human})"

  local db_exists
  db_exists="$(dc exec -T postgres psql -U "$POSTGRES_USER" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '${TARGET_DB}'" | tr -d '[:space:]')"

  if [[ "$db_exists" == "1" ]]; then
    if [[ "$DROP_EXISTING" != "true" ]]; then
      log_err "ERROR" "Target database '${TARGET_DB}' already exists. Pass --drop-existing to recreate it cleanly, or choose a different --target-db."
      exit 1
    fi
    log "INFO" "Dropping existing target database '${TARGET_DB}' after terminating active connections..."
    dc exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c \
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${TARGET_DB}' AND pid <> pg_backend_pid();" >/dev/null
    dc exec -T postgres dropdb --if-exists -U "$POSTGRES_USER" "$TARGET_DB"
  fi

  log "INFO" "Creating clean target database '${TARGET_DB}'..."
  dc exec -T postgres createdb -U "$POSTGRES_USER" "$TARGET_DB"

  log "INFO" "Restoring backup into '${TARGET_DB}' (ON_ERROR_STOP=1)..."
  gzip -dc "$local_backup" | dc exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$TARGET_DB" >/dev/null

  local table_count
  table_count="$(dc exec -T postgres psql -U "$POSTGRES_USER" -d "$TARGET_DB" -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';" | tr -d '[:space:]')"

  log "INFO" "Tables restored in '${TARGET_DB}' (public schema, count=${table_count}):"
  dc exec -T postgres psql -U "$POSTGRES_USER" -d "$TARGET_DB" -c \
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name;"

  end_epoch="$(date -u +%s)"
  duration_sec=$((end_epoch - start_epoch))
  log "INFO" "Restore completed successfully | file=${BACKUP_FILE} targetDb=${TARGET_DB} tableCount=${table_count} durationSec=${duration_sec}"
}

main "$@"
