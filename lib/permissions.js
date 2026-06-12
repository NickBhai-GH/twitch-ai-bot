'use strict';

// Maps Twitch message tags to a numeric permission level.
// Higher number = more power. Used for command access AND moderation immunity.

const LEVELS = {
  everyone: 0,
  subscriber: 1,
  vip: 2,
  moderator: 3,
  broadcaster: 4,
};

function levelOf(tags, channelLogin) {
  const badges = tags.badges || {};
  const login = (tags.username || '').toLowerCase();
  if (badges.broadcaster === '1' || login === channelLogin) return LEVELS.broadcaster;
  if (tags.mod || badges.moderator === '1') return LEVELS.moderator;
  if (badges.vip === '1') return LEVELS.vip;
  if (tags.subscriber || badges.subscriber || badges.founder) return LEVELS.subscriber;
  return LEVELS.everyone;
}

// Accepts a permission name ("moderator") and returns its numeric level.
function required(name) {
  return LEVELS[(name || 'everyone').toLowerCase()] ?? 0;
}

function nameOf(level) {
  return Object.keys(LEVELS).find((k) => LEVELS[k] === level) || 'everyone';
}

module.exports = { LEVELS, levelOf, required, nameOf };
