// Jukebox now-playing bridge — runs inside a logged-in music.youtube.com tab.
// Plays the stream song-request queue in HIS session by navigating to each track.
// - YT Music fires no reliable "ended" event, so we POLL time and advance near the end.
// - Forces "Song" (audio) mode after each load.
// - Suppresses the cold-start check briefly after navigating, so the page-reload gap
//   can't trigger a runaway advance loop.

(function () {
  const BASE = "http://127.0.0.1:4747";
  let queue = [];
  let curKey = null;     // identifies current song; resets per-song flags on change
  let endFired = false;  // advance once per song
  let songDone = false;  // "Song" mode handled for this song
  let advancing = false;

  function vid() { return document.querySelector("video"); }
  function isPlaying() { const v = vid(); return !!(v && !v.paused && !v.ended && v.currentTime > 0); }

  // Click YT Music's Song/Video toggle to "Song" (audio-only). Best-effort; returns
  // true once handled (or nothing to do), false if the toggle hasn't rendered yet.
  function forceSongMode() {
    const toggle = document.querySelector("ytmusic-av-toggle");
    if (!toggle) return false;
    let songTab = null;
    toggle.querySelectorAll("tp-yt-paper-tab, button").forEach((t) => {
      if ((t.textContent || "").trim().toLowerCase() === "song") songTab = t;
    });
    if (!songTab) return true; // audio-only track / no toggle tabs — nothing to switch
    const selected = songTab.getAttribute("aria-selected") === "true" || (songTab.className || "").includes("selected");
    if (!selected) songTab.click();
    return true;
  }

  async function advance() {
    if (advancing || !queue.length) return;
    advancing = true;
    const next = queue[0];
    try { await fetch(BASE + "/queue/next", { method: "POST" }); } catch {}
    sessionStorage.setItem("jbNavAt", String(Date.now())); // remember we navigated (survives reload)
    location.href = "https://music.youtube.com/watch?v=" + encodeURIComponent(next.id);
  }

  function recentlyNavigated() {
    return Date.now() - (parseInt(sessionStorage.getItem("jbNavAt"), 10) || 0) < 12000;
  }

  // Cold-start: only when genuinely idle AND we didn't just navigate here.
  function maybeStart() {
    if (recentlyNavigated() || isPlaying() || !queue.length) return;
    advance();
  }

  // ~3x/sec: keep Song mode, detect new song, advance ~0.8s before the end.
  function tick() {
    const v = vid();
    if (!v) return;
    const key = (v.currentSrc || "") + "|" + Math.round(v.duration || 0);
    if (key !== curKey) { curKey = key; endFired = false; songDone = false; }
    if (!songDone) songDone = forceSongMode();
    if (!endFired && v.duration > 0 && v.currentTime > 0 && v.currentTime >= v.duration - 0.8) {
      endFired = true;
      if (queue.length) advance();
    }
  }

  function connectWs() {
    let ws;
    try { ws = new WebSocket("ws://127.0.0.1:4747"); } catch { return setTimeout(connectWs, 3000); }
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "queue") { queue = m.items || []; setTimeout(maybeStart, 400); }
      if (m.type === "control" && m.action === "skip") { advancing = false; advance(); }
    };
    ws.onclose = () => setTimeout(connectWs, 3000);
    ws.onerror = () => {};
  }

  async function poll() {
    try { const r = await fetch(BASE + "/queue/list"); if (r.ok) { queue = await r.json(); maybeStart(); } } catch {}
  }

  setInterval(tick, 300);
  setInterval(poll, 5000);
  poll();
  connectWs();
})();
