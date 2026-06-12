# Porting notes — making this repo clone-and-run

This is the audit trail for turning the live `~/twitch-ai-bot` into a portable
template anyone can clone, drop in their own keys/channel, and run. Read this
before flipping the repo public.

## What was changed (vs the live bot)

**Secrets / identity removed**
- `.env.example` rewritten: real username/user-id replaced with placeholders;
  now documents all ~75 env vars (was 15), grouped with sane defaults.
- All live `data/*.json` (real channel config, learned regulars, persona DB)
  are **gitignored**. Shipped instead as de-personalized `data/*.json.example`
  seeds. `scripts/setup.sh` copies them into place on first run.
- `slang.json.example` keeps the reusable internet-slang dictionary but drops
  entries that referenced you / family personally.

**Hardcoded "Nick-isms" externalized**
- `lib/alertpause.js` — the `wss://stream.nickbhai.xyz/...` fallback is gone;
  `DASHBOARD_WS_URL` is now env-only and the module disables itself when unset.
- `bot.js` — `AMBIENT_CHANNELS` default `kazehub` → empty.
- `lib/targets.js` — `TWITCH_CHANNEL` fallback `nickbhai` → empty.
- `lib/seventv.js` — User-Agent `nickbhai-twitch-bot` → `twitch-ai-bot`.
- `public/overlay.html` — demo queue with real viewer logins/songs → generic
  `viewer1..5` / `Sample Track`.
- `public/player.html`, `overlay.html` — "NICKBHAI" titles → generic.

**Added for portability**
- `scripts/setup.sh` + `npm run setup` — idempotent first-run seeding.
- `deploy/*.service` — systemd --user unit templates (edit `User=` + `WorkingDirectory=`).
- `.gitignore` rewritten: tracks code + `*.example`, ignores `.env`, live
  `data/*`, `*.db`, venv, node_modules, tts/avatar output.
- README: title genericized, setup + systemd sections rewritten for a fresh clone.

**Verification**
- `npm run selftest` → 24 passed / 0 failed on the sanitized copy.
- `git` dry-run confirms no token / user-id / real domain in tracked files.
- Fresh `setup.sh` run seeds `.env` + `data/` correctly; seeded files stay untracked.

## Still TODO before this is truly turnkey

1. **Comments still name you + friends.** `bot.js`, `lib/twitch.js`,
   `lib/guests.js`, `lib/alertpause.js` etc. have explanatory comments that say
   "Nick", `#nickbhai`, `chillwithana`, `kazehub`. Harmless functionally, but
   they name real people. **Decide before PUBLIC:** scrub these, or keep the
   repo private. (Grep: `grep -rniE 'nick|kazehub|chillwithana' bot.js lib/`.)
2. **TTS path is undocumented for a stranger.** `tts_server.py` needs a Python
   3.11 venv with Kokoro. README mentions it but there's no `requirements.txt`
   or build script. Add one if voice should work out-of-the-box.
3. **Personas DB.** `scripts/seed-personas.js` exists; confirm it builds an
   empty DB from scratch (don't ship your real `personas.db`).
4. **yt-music-extension/** — a Chrome extension for now-playing. Works, but
   undocumented. Add a one-liner on loading it (or split it to its own repo).
5. **Token refresh** uses twitchtokengenerator.com's public client id. Fine,
   but document the "bring your own Twitch app" path for anyone who wants it.
6. **LICENSE** — none yet. Add one (MIT?) if this goes public.

## Where this lives
- Sanitized template: `~/repos-template/twitch-ai-bot/` (this dir, git-init'd).
- Original untouched live bot: `~/twitch-ai-bot/` (still running).
- Nothing here has been pushed — waiting on SSH key + GitHub account name.
