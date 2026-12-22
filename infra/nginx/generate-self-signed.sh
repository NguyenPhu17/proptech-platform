#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERT_DIR="${TLS_CERT_DIR:-${SCRIPT_DIR}/certs}"
DOMAIN="${DOMAIN_NAME:-localhost}"
DAYS="${TLS_CERT_DAYS:-365}"
FORCE="${FORCE_REGEN:-false}"

CERT_FILE="${CERT_DIR}/fullchain.pem"
KEY_FILE="${CERT_DIR}/privkey.pem"

if [[ -f "${CERT_FILE}" && -f "${KEY_FILE}" && "${FORCE}" != "true" ]]; then
  echo "TLS certificate and key already exist in ${CERT_DIR}. Skipping generation (set FORCE_REGEN=true to overwrite)."
  exit 0
fi

mkdir -p "${CERT_DIR}"
chmod 700 "${CERT_DIR}"

if [[ "${DOMAIN}" == "localhost" ]]; then
  SAN="DNS:localhost,IP:127.0.0.1"
else
  SAN="DNS:${DOMAIN},DNS:localhost,IP:127.0.0.1"
fi

openssl req -x509 -nodes -newkey rsa:2048 \
  -days "${DAYS}" \
  -keyout "${KEY_FILE}" \
  -out "${CERT_FILE}" \
  -subj "/CN=${DOMAIN}" \
  -addext "subjectAltName=${SAN}"

chmod 600 "${KEY_FILE}"
chmod 644 "${CERT_FILE}"

echo "Generated self-signed TLS certificate for '${DOMAIN}' in ${CERT_DIR}."
