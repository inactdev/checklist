#!/bin/bash
# Publishes the sync service from GitHub and hands its address to the next step.
# Until it has been set up there is nothing to publish, and the app goes out
# without syncing.
set -euo pipefail

if [ -z "${CLOUDFLARE_API_TOKEN:-}${CLOUDFLARE_ACCOUNT_ID:-}${SETUP_PASSWORD:-}" ]; then
  echo "The sync service is not set up yet, so the app is published without syncing."
  exit 0
fi
# Half set up is a mistake worth stopping for.
for name in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID SETUP_PASSWORD; do
  if [ -z "${!name:-}" ]; then
    echo "::error::The secret $name is missing from the \"service\" environment in the repository settings."
    exit 1
  fi
done

# The Claude key is optional: without it, everything but talking works.
if [ -z "${CLAUDE_API_KEY:-}" ]; then
  echo "::notice::There is no CLAUDE_API_KEY secret, so none is sent to the sync service."
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ SETUP_PASSWORD: process.env.SETUP_PASSWORD, CLAUDE_API_KEY: process.env.CLAUDE_API_KEY || undefined }))' "$work/secrets.json"
WRANGLER_OUTPUT_FILE_PATH="$work/output" npx wrangler deploy --config service/wrangler.jsonc --secrets-file "$work/secrets.json"

url=$(jq -r 'select(.type == "deploy") | .targets[0] // empty' "$work/output")
if [[ ! $url =~ ^https://[a-z0-9.-]+\.workers\.dev$ ]]; then
  echo "::error::The service was published, but its address could not be read."
  exit 1
fi
echo "url=$url" >> "$GITHUB_OUTPUT"
echo "The sync service is at $url"
