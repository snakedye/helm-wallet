#!/bin/sh
set -eu

# The node secret and ledger data are private to the helm user.
umask 077

KEY_FILE="${HELM_SECRET_KEY_FILE:-/var/lib/helm/secret.key}"
mkdir -p "$(dirname "$KEY_FILE")"

validate_key() {
  if [ "${#1}" -ne 64 ]; then
    echo "helm-node: node key must be 64 hex characters" >&2
    exit 1
  fi
  case "$1" in
    *[!0-9a-fA-F]*)
      echo "helm-node: node key must be 64 hex characters" >&2
      exit 1
      ;;
  esac
}

# An explicitly supplied key always wins and is never written to the volume.
if [ -n "${HELM_SECRET_KEY:-}" ]; then
  validate_key "$HELM_SECRET_KEY"
elif [ -n "${SECRET_KEY:-}" ]; then
  validate_key "$SECRET_KEY"
  HELM_SECRET_KEY="$SECRET_KEY"
  export HELM_SECRET_KEY
else
  if [ -f "$KEY_FILE" ]; then
    HELM_SECRET_KEY="$(tr -d '\r\n' < "$KEY_FILE")"
    validate_key "$HELM_SECRET_KEY"
    chmod 600 "$KEY_FILE"
  else
    tmp_file="$(mktemp "${KEY_FILE}.XXXXXX")"
    trap 'rm -f "$tmp_file"' EXIT HUP INT TERM
    # 32 bytes of operating-system randomness, hex encoded, never echoed.
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$tmp_file"
    HELM_SECRET_KEY="$(cat "$tmp_file")"
    validate_key "$HELM_SECRET_KEY"
    chmod 600 "$tmp_file"
    mv "$tmp_file" "$KEY_FILE"
    trap - EXIT HUP INT TERM
  fi
  export HELM_SECRET_KEY
fi

: "${HELM_NETWORK_PROFILE:=helm-revised-pilot-v1}"
: "${HELM_NETWORK_NAME:=helm-exp-pilot}"
: "${HELM_API_PORT:=3333}"
: "${HELM_P2P_PORT:=9000}"
: "${HELM_INDEX_DB_PATH:=/var/lib/helm/index.db}"
: "${HELM_BLOCK_FILE:=/var/lib/helm/blocks.dat}"

export HELM_NETWORK_PROFILE HELM_NETWORK_NAME HELM_API_PORT HELM_P2P_PORT
export HELM_INDEX_DB_PATH HELM_BLOCK_FILE

if [ -n "${HELM_COMMIT:-}" ]; then
  echo "helm-node: revision ${HELM_COMMIT}"
fi

exec "$@"
