#!/usr/bin/env bash
# First-run setup: seed config from the committed *.example files without
# clobbering anything you've already edited. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Seeding .env"
if [ ! -f .env ]; then
  cp .env.example .env
  echo "    created .env  (edit it and fill in your Twitch token)"
else
  echo "    .env already exists — left untouched"
fi

echo "==> Seeding data/ config from examples"
for ex in data/*.json.example; do
  [ -e "$ex" ] || continue
  target="${ex%.example}"
  if [ ! -f "$target" ]; then
    cp "$ex" "$target"
    echo "    created $target"
  else
    echo "    $(basename "$target") exists — left untouched"
  fi
done

echo
echo "Next:"
echo "  1. Edit .env            (Twitch token + scopes — see README)"
echo "  2. Edit data/lore.json  (tell the bot who you are)"
echo "  3. npm install"
echo "  4. npm run selftest && npm start"
