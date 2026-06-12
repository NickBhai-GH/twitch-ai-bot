# Twitch AI Mod Bot

A self-hosted Twitch chat bot that replaces Fossabot, with a **local AI brain**
(Ollama) for chat replies and borderline moderation. Nothing leaves your machine
except the calls to Twitch itself.

## What it does

- **Moderation** (hybrid): instant rule filters (caps, links, banned words,
  symbols, emote spam, repetition) + an AI backstop for borderline messages.
  Escalating punishment (delete → timeout → longer timeout → ban), mods/broadcaster
  immune, link `!permit` system.
- **Custom commands**: `!addcom`, `!editcom`, `!delcom` live from chat, with
  permission levels, cooldowns, and counters.
- **Built-in variables**: `$(user)`, `$(touser)`, `$(args)`, `$(1)`, `$(count)`,
  `$(uptime)`, `$(game)`, `$(title)`, `$(followage)`, `$(random a b)`.
- **Timers**: rotating scheduled messages that only fire when chat is active.
- **Quotes**: `!quote add`, `!quote`, `!quote <n>`, `!quote del <n>`.
- **Shoutouts**: `!so @user` (posts a shoutout + triggers Twitch's native one).
- **AI chat**: viewers `@mention` the bot and the local model answers.

## Setup

```bash
git clone <your-repo-url> twitch-ai-bot && cd twitch-ai-bot
./scripts/setup.sh     # seeds .env + data/ config from the example files
npm install
# now edit .env (Twitch token — see below) and data/lore.json (who you are)
```

`scripts/setup.sh` copies every `*.example` into place without overwriting
anything you've already edited, so it's safe to re-run after a `git pull`.

### Token & scopes

The bot runs on your broadcaster account, so it can moderate its own channel
without being "added as a mod". Generate a token at
**twitchtokengenerator.com** with these scopes:

```
chat:read   chat:edit
moderator:manage:banned_users     (timeout / ban)
moderator:manage:chat_messages    (delete messages)
moderator:read:followers          ($(followage))
moderator:read:chatters
moderator:manage:shoutouts        (!so)
moderator:manage:chat_settings
moderator:manage:announcements
```

Put the access token in `TWITCH_OAUTH` (with `oauth:` prefix) **and**
`TWITCH_ACCESS_TOKEN` (without prefix), and the refresh token in
`TWITCH_REFRESH_TOKEN`. The bot auto-detects which scopes you granted and turns
the matching features on; missing scopes are logged, never crash.

## Run

```bash
npm run selftest    # offline logic check, no Twitch needed
npm run test-brain  # check the local AI answers
npm start           # start the bot (leave running while you stream)
```

On startup it prints which moderation actions are active based on your scopes.

## Built-in commands

| Command | Who | What |
|---|---|---|
| `!addcom !name <response> [-cd=10] [-p=moderator]` | mod | create a command |
| `!editcom !name <response>` / `!delcom !name` | mod | edit / delete |
| `!commands` | all | list custom commands |
| `!uptime` `!game` `!title` `!followage [user]` | all | stream info |
| `!quote` / `!quote <n>` / `!quote add <text>` / `!quote del <n>` | all / mod | quotes |
| `!so @user` | mod | shoutout |
| `!permit @user [seconds]` | mod | let someone post one link |
| `!modset <path> <on\|off\|number>` | mod | tune a filter, e.g. `!modset caps.enabled off` |
| `!addtimer <name> <seconds> <message>` / `!deltimer <name>` | mod | timers |
| `@botname <question>` | all | ask the AI |

## Tuning moderation

Filters live in `data/filters.json` (created on first run) and can be edited live
with `!modset`, e.g.:

```
!modset links.enabled off
!modset caps.maxPercent 80
!modset aiModeration.enabled off
```

Banned words: edit `data/filters.json` → `bannedWords.words` (array) or
`bannedWords.regex` (array of patterns).

## Files

```
bot.js              main pipeline: moderation -> commands -> AI
lib/twitch.js       Helix API + token refresh + scope detection
lib/moderation.js   rule filters, escalation, permits
lib/commands.js     built-in + custom command engine
lib/variables.js    $(...) resolution
lib/permissions.js  role -> level
lib/timers.js       scheduled messages
lib/ai.js           Ollama chat + moderation classifier
lib/store.js        atomic JSON persistence
data/               commands / quotes / counters / timers / filters (auto-created)
```

## Voice + OBS overlay (live)

- **Voice:** AI replies are spoken via Kokoro `bm_george` by `tts_server.py`
  (CPU, ~1.5s/sentence). Runs in the `tts-venv` (Python 3.11). Toggle with
  `ENABLE_VOICE` in `.env`.
- **Overlay:** the bot serves a browser-source overlay at
  `http://127.0.0.1:4747/overlay`. It shows each Q&A as a CRT-styled card,
  plays the voice clip, and flashes mod-action toasts. Toggle `ENABLE_OVERLAY`.

### Add to OBS
1. Sources → **+** → **Browser**.
2. URL: `http://127.0.0.1:4747/overlay` — Width `1920`, Height `1080`.
3. Tick **Control audio via OBS** so viewers hear the bot's voice.
4. (The page background is transparent, so only the card/toasts show.)

## Always-on (systemd --user)

Unit templates live in `deploy/` — copy them in, edit the `WorkingDirectory`
and `User`, then enable. With `loginctl enable-linger $USER` they survive
reboot/logout.

```bash
mkdir -p ~/.config/systemd/user
cp deploy/*.service ~/.config/systemd/user/
# edit each: set WorkingDirectory to your clone path and User= to your login
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now twitch-bot.service        # the chat/AI/mod core
# optional extras (only if you use them):
# systemctl --user enable --now twitch-bot-overlay.service   # overlay/jukebox, :4747
# systemctl --user enable --now twitch-bot-tts.service       # Kokoro voice server
```

The three services split cleanly: restart **twitch-bot** freely (chat/AI/mod) —
the overlay and TTS keep running. Restart **twitch-bot-overlay** only when you
change the overlay/queue/player pages (it briefly drops the OBS browser source,
which auto-reconnects). Do NOT run `npm start` alongside the service — two bot
instances fight over chat.

```
systemctl --user status  twitch-bot
journalctl --user -u twitch-bot -f       # live logs
```

## Roadmap (not built yet)

- Loyalty points / mini-games.
- Per-user short memory in AI chat.
