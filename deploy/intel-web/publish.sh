#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MODE="${1:-all}"
HOST="${RM_INTEL_WEB_HOST:-}"
REMOTE_ROOT="${RM_INTEL_WEB_REMOTE_ROOT:-/var/www/rockmount-intel}"
WEB_SRC="${RM_INTEL_WEB_SRC:-$ROOT/apps/intel-web/dist}"
DATA_SRC="${RM_INTEL_DATA_SRC:-$ROOT/deploy/.cache/intel-web-public}"
SITE_URL="${RM_INTEL_WEB_URL:-https://rockmount.lemonation.cloud}"
CADDY_FILE="$ROOT/deploy/intel-web/rockmount-intel.caddy"

if [[ "$MODE" != "web" && "$MODE" != "data" && "$MODE" != "caddy" && "$MODE" != "all" ]]; then
  echo "usage: RM_INTEL_WEB_HOST=<ssh-host> bash deploy/intel-web/publish.sh [web|data|caddy|all]" >&2
  exit 2
fi
if [[ -z "$HOST" ]]; then
  echo "RM_INTEL_WEB_HOST is required (ssh alias or user@host); no host is hardcoded in this repository" >&2
  exit 2
fi

precompress_dir() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  while IFS= read -r -d '' file; do
    gzip -9 -c "$file" > "$file.gz.tmp"
    mv "$file.gz.tmp" "$file.gz"
  done < <(find "$dir" -type f \( -name '*.json' -o -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' -o -name '*.txt' \) ! -name '*.gz' -print0)
}

verify_live() {
  local healthz manifest
  healthz="$(curl -fsS -o /dev/null -w '%{http_code}' "$SITE_URL/healthz")"
  manifest="$(curl -fsS -o /dev/null -w '%{http_code}' "$SITE_URL/data/manifest.json")"
  [[ "$healthz" == "200" ]] || { echo "live verification failed: /healthz returned $healthz" >&2; exit 1; }
  [[ "$manifest" == "200" ]] || { echo "live verification failed: /data/manifest.json returned $manifest" >&2; exit 1; }
  echo "live verification ok: /healthz=$healthz /data/manifest.json=$manifest"
}

publish_web() {
  [[ -d "$WEB_SRC" ]] || { echo "web source missing: $WEB_SRC (build apps/intel-web first)" >&2; exit 1; }
  precompress_dir "$WEB_SRC"
  ssh "$HOST" "mkdir -p '$REMOTE_ROOT/data'"
  rsync -az --delete \
    --exclude 'data/' \
    --exclude 'data/***' \
    --exclude 'llms.txt' \
    --exclude 'llms.txt.*' \
    "$WEB_SRC/" "$HOST:$REMOTE_ROOT/"
  echo "web published to $HOST:$REMOTE_ROOT (live data/ and llms.txt preserved)"
}

publish_data() {
  if [[ -d "$DATA_SRC/data" ]]; then
    precompress_dir "$DATA_SRC/data"
    ssh "$HOST" "mkdir -p '$REMOTE_ROOT/data/editions'"
    rsync -az --delete \
      --exclude 'editions/' \
      --exclude 'editions/***' \
      "$DATA_SRC/data/" "$HOST:$REMOTE_ROOT/data/"
    if [[ -d "$DATA_SRC/data/editions" ]]; then
      rsync -az "$DATA_SRC/data/editions/" "$HOST:$REMOTE_ROOT/data/editions/"
    fi
    if [[ -f "$DATA_SRC/llms.txt" ]]; then
      gzip -9 -c "$DATA_SRC/llms.txt" > "$DATA_SRC/llms.txt.gz.tmp"
      mv "$DATA_SRC/llms.txt.gz.tmp" "$DATA_SRC/llms.txt.gz"
      rsync -az "$DATA_SRC/llms.txt" "$DATA_SRC/llms.txt.gz" "$HOST:$REMOTE_ROOT/"
    fi
  elif [[ -f "$DATA_SRC/manifest.json" ]]; then
    precompress_dir "$DATA_SRC"
    ssh "$HOST" "mkdir -p '$REMOTE_ROOT/data/editions'"
    rsync -az --delete \
      --exclude 'editions/' \
      --exclude 'editions/***' \
      "$DATA_SRC/" "$HOST:$REMOTE_ROOT/data/"
    if [[ -d "$DATA_SRC/editions" ]]; then
      rsync -az "$DATA_SRC/editions/" "$HOST:$REMOTE_ROOT/data/editions/"
    fi
  else
    echo "data source missing: $DATA_SRC (expected exporter output root or a data/ directory)" >&2
    exit 1
  fi
  echo "data published to $HOST:$REMOTE_ROOT/data"
}

publish_caddy() {
  [[ -f "$CADDY_FILE" ]] || { echo "missing $CADDY_FILE" >&2; exit 1; }
  rsync -az "$CADDY_FILE" "$HOST:/tmp/rockmount-intel.caddy"
  ssh "$HOST" "sudo install -m 644 /tmp/rockmount-intel.caddy /etc/caddy/rockmount-intel.caddy && rm -f /tmp/rockmount-intel.caddy && sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy"
  echo "caddy config installed and reloaded"
}

case "$MODE" in
  web)
    publish_web
    verify_live
    ;;
  data)
    publish_data
    verify_live
    ;;
  caddy)
    publish_caddy
    verify_live
    ;;
  all)
    publish_caddy
    publish_web
    publish_data
    verify_live
    ;;
esac
