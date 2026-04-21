#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .dev.vars ]; then
  cp .dev.vars.example .dev.vars
  echo "Created .dev.vars from .dev.vars.example"
fi

current_key="$(grep '^CREDENTIAL_ENCRYPTION_KEY=' .dev.vars | cut -d= -f2- || true)"
if [ -z "$current_key" ] || [ "$current_key" = "0000000000000000000000000000000000000000000000000000000000000000" ]; then
  new_key="$(openssl rand -hex 32)"
  if grep -q '^CREDENTIAL_ENCRYPTION_KEY=' .dev.vars; then
    perl -0pi -e "s/^CREDENTIAL_ENCRYPTION_KEY=.*/CREDENTIAL_ENCRYPTION_KEY=${new_key}/m" .dev.vars
  else
    printf '\nCREDENTIAL_ENCRYPTION_KEY=%s\n' "$new_key" >> .dev.vars
  fi
  echo "Wrote fresh CREDENTIAL_ENCRYPTION_KEY to .dev.vars"
fi

create_output="$(pnpm exec wrangler d1 create gws_mcp --local 2>&1 || true)"
printf '%s\n' "$create_output"
if printf '%s' "$create_output" | grep -Eqi 'error|failed'; then
  if ! printf '%s' "$create_output" | grep -Eqi 'already exists|existing|created'; then
    echo "wrangler d1 create failed" >&2
    exit 1
  fi
fi

pnpm exec wrangler d1 migrations apply gws_mcp --local

cat <<'EOF'

Local bootstrap complete.
Next steps:
  1. Inspect .dev.vars and replace any fake OAuth credentials if needed.
  2. Start the worker: pnpm dev
  3. Run tests: pnpm test
EOF
