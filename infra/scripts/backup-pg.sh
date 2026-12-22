#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env}"
CLI_COMPOSE_FILE=""
CLI_BUCKET=""
CLI_RETENTION_DAYS=""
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
    log_err "ERROR" "Backup failed (exit code ${exit_code}). Temporary files cleaned up."
  fi
  exit "$exit_code"
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: backup-pg.sh [OPTIONS]

Dump PostgreSQL from the running Docker Compose stack, compress with gzip,
validate archive integrity, upload to MinIO, and enforce retention cleanup.

Options:
  --compose-file <path>     Docker Compose file (overrides COMPOSE_FILE / auto-detect)
  --env-file <path>         Environment file to load safely (default: <repo>/.env)
  --bucket <name>           Target MinIO backup bucket (overrides MINIO_BACKUP_BUCKET)
  --retention-days <days>   Delete backups older than N days (overrides BACKUP_RETENTION_DAYS)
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
      --retention-days)
        [[ $# -ge 2 ]] || { log_err "ERROR" "Missing value for --retention-days"; exit 1; }
        CLI_RETENTION_DAYS="$2"
        shift 2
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

main() {
  local start_epoch end_epoch duration_sec
  start_epoch="$(date -u +%s)"

  parse_args "$@"

  if [[ "$ENV_FILE" != /* && -f "$ENV_FILE" ]]; then
    ENV_FILE="$(pwd)/${ENV_FILE}"
  elif [[ "$ENV_FILE" != /* ]]; then
    ENV_FILE="${REPO_ROOT}/${ENV_FILE}"
  fi
  load_env_file "$ENV_FILE"

  resolve_compose_file

  POSTGRES_USER="${POSTGRES_USER:-}"
  POSTGRES_DB="${POSTGRES_DB:-}"
  MINIO_BACKUP_BUCKET="${CLI_BUCKET:-${MINIO_BACKUP_BUCKET:-proptech-backups}}"
  BACKUP_RETENTION_DAYS="${CLI_RETENTION_DAYS:-${BACKUP_RETENTION_DAYS:-14}}"

  if [[ -z "$POSTGRES_USER" || -z "$POSTGRES_DB" ]]; then
    log_err "ERROR" "POSTGRES_USER and POSTGRES_DB must be set in the environment or ${ENV_FILE}."
    exit 1
  fi
  if [[ ! "$POSTGRES_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    log_err "ERROR" "Invalid POSTGRES_USER format: ${POSTGRES_USER}"
    exit 1
  fi
  if [[ ! "$POSTGRES_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    log_err "ERROR" "Invalid POSTGRES_DB format: ${POSTGRES_DB}"
    exit 1
  fi
  if [[ ! "$MINIO_BACKUP_BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]]; then
    log_err "ERROR" "Invalid MINIO_BACKUP_BUCKET name: ${MINIO_BACKUP_BUCKET}"
    exit 1
  fi
  if [[ ! "$BACKUP_RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]]; then
    log_err "ERROR" "BACKUP_RETENTION_DAYS must be a positive integer (got: ${BACKUP_RETENTION_DAYS})"
    exit 1
  fi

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

  WORK_DIR="$(mktemp -d)"
  chmod 700 "$WORK_DIR"

  local timestamp backup_file backup_path size_bytes size_human
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  backup_file="proptech_${POSTGRES_DB}_${timestamp}.sql.gz"
  backup_path="${WORK_DIR}/${backup_file}"

  log "INFO" "Starting PostgreSQL backup | compose=${COMPOSE_FILE} db=${POSTGRES_DB} bucket=${MINIO_BACKUP_BUCKET} retentionDays=${BACKUP_RETENTION_DAYS} file=${backup_file}"

  dc exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl | gzip -9 > "$backup_path"

  if [[ ! -s "$backup_path" ]]; then
    log_err "ERROR" "Backup archive is empty: ${backup_file}"
    exit 1
  fi

  gzip -t "$backup_path"
  size_bytes="$(wc -c < "$backup_path" | tr -d ' ')"
  size_human="$(du -h "$backup_path" | awk '{print $1}')"
  log "INFO" "Dump verified with gzip -t | file=${backup_file} sizeBytes=${size_bytes} (${size_human})"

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
    mc mb --ignore-existing "backup_target/${bucket}" >/dev/null
    mc pipe "backup_target/${bucket}/${object_name}" >/dev/null
  ' sh "$MINIO_BACKUP_BUCKET" "$backup_file" < "$backup_path"

  local remote_meta remote_size
  remote_meta="$(dc exec -T minio sh -c '
    set -eu
    bucket="$1"
    object_name="$2"
    cfg="$(mktemp -d)"
    trap "rm -rf \"$cfg\"" EXIT
    export MC_CONFIG_DIR="$cfg"
    mc alias set backup_target http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
    mc ls --json "backup_target/${bucket}/${object_name}"
  ' sh "$MINIO_BACKUP_BUCKET" "$backup_file")"

  remote_size="$(printf '%s\n' "$remote_meta" | awk -F'"size":' 'NF>1{split($2,a,","); gsub(/[[:space:]]/,"",a[1]); print a[1]; exit}')"
  if [[ -z "$remote_size" || "$remote_size" != "$size_bytes" ]]; then
    log_err "ERROR" "Uploaded object verification failed (local=${size_bytes}B, remote=${remote_size:-missing}B)"
    exit 1
  fi
  log "INFO" "Upload succeeded | target=minio://${MINIO_BACKUP_BUCKET}/${backup_file} remoteSizeBytes=${remote_size}"

  local prune_pattern prune_output deleted_count obj
  prune_pattern="proptech_${POSTGRES_DB}_*.sql.gz"
  prune_output="$(dc exec -T minio sh -c '
    set -eu
    bucket="$1"
    pattern="$2"
    older_than="$3"
    cfg="$(mktemp -d)"
    trap "rm -rf \"$cfg\"" EXIT
    export MC_CONFIG_DIR="$cfg"
    mc alias set backup_target http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
    mc find "backup_target/${bucket}" --maxdepth 1 --name "$pattern" --older-than "$older_than" --print "{base}" | while IFS= read -r obj; do
      [ -n "$obj" ] || continue
      mc rm --force "backup_target/${bucket}/${obj}" >/dev/null
      printf "%s\n" "$obj"
    done
  ' sh "$MINIO_BACKUP_BUCKET" "$prune_pattern" "${BACKUP_RETENTION_DAYS}d")"

  deleted_count=0
  if [[ -n "$prune_output" ]]; then
    while IFS= read -r obj; do
      [[ -n "$obj" ]] || continue
      deleted_count=$((deleted_count + 1))
      log "INFO" "Pruned expired backup | object=minio://${MINIO_BACKUP_BUCKET}/${obj}"
    done <<< "$prune_output"
  fi

  end_epoch="$(date -u +%s)"
  duration_sec=$((end_epoch - start_epoch))
  log "INFO" "Backup completed successfully | file=${backup_file} sizeBytes=${size_bytes} bucket=${MINIO_BACKUP_BUCKET} prunedCount=${deleted_count} durationSec=${duration_sec}"
}

main "$@"
