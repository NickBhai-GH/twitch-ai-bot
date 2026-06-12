'use strict';

// Standalone overlay service entry point. Runs as its own systemd unit
// (twitch-bot-overlay.service) so the overlay, song queue, and jukebox keep serving
// even while the bot restarts or crashes.

require('dotenv').config();
const overlay = require('./lib/overlay');

const port = Number(process.env.OVERLAY_PORT || 4747);
overlay.start(port);
console.log('[overlay-server] standalone overlay service up on ' + port);
