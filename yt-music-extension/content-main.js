// MAIN-world helper: calls YT Music's internal command resolver to add a song.
(function () {
  const log = (...a) => console.log("%c[JUKEBOX-MAIN]", "color:#5eead4", ...a);
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.__jb !== "inject") return;
    const { videoId, position } = e.data;
    const app = document.querySelector("ytmusic-app");
    log("inject request", videoId, "| ytmusic-app?", !!app, "| resolveCommand?", app && typeof app.resolveCommand);
    let ok = false, error = null;
    try {
      const ret = app.resolveCommand({
        queueAddEndpoint: { queueTarget: { videoId }, queueInsertPosition: position || "INSERT_AT_END" },
      });
      ok = true;
      log("resolveCommand returned:", ret);
    } catch (err) {
      error = String(err);
      log("resolveCommand THREW:", err);
    }
    window.postMessage({ __jb: "injectResult", videoId, ok, error }, "*");
  });
  log("main-world helper ready");
})();
