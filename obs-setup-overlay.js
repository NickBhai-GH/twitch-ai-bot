'use strict';

// Adds (or fixes + refreshes) the AI overlay Browser Source in OBS via obs-websocket,
// with audio routed into the stream. Also prints what it finds so we can debug.
// Run: node obs-setup-overlay.js

require('dotenv').config();
const OBSWebSocket = require('obs-websocket-js').default;

const OVERLAY_URL = `http://127.0.0.1:${process.env.OVERLAY_PORT || 4747}/overlay`;
const OBS_WS = process.env.OBS_WS_URL || 'ws://127.0.0.1:4455';
const OBS_PW = process.env.OBS_WS_PASSWORD || 'bnCgmBuYUJ6BKMXB';
const SOURCE = 'AI Overlay';

(async () => {
  const obs = new OBSWebSocket();
  const hello = await obs.connect(OBS_WS, OBS_PW);
  console.log(`[obs] connected (obs-websocket ${hello.obsWebSocketVersion})`);

  const { currentProgramSceneName: scene } = await obs.call('GetCurrentProgramScene');
  const { scenes } = await obs.call('GetSceneList');
  console.log(`[obs] current scene: "${scene}" | all scenes: ${scenes.map((s) => s.sceneName).join(', ')}`);

  const { inputs } = await obs.call('GetInputList');
  const browsers = inputs.filter((i) => (i.inputKind || '').includes('browser'));
  console.log('[obs] existing browser sources:');
  for (const b of browsers) {
    const { inputSettings } = await obs.call('GetInputSettings', { inputName: b.inputName });
    console.log(`   - "${b.inputName}" (${b.inputKind}) url=${inputSettings.url || '(none)'}`);
  }
  const browserKind = (browsers[0] && browsers[0].inputKind) || 'browser_source';

  const settings = { url: OVERLAY_URL, width: 1920, height: 1080, reroute_audio: true };
  const existing = inputs.find((i) => i.inputName === SOURCE);

  if (existing) {
    // Hard reload via about:blank -> url. More reliable than refreshnocache at
    // reviving a CEF instance that got stuck after the bot's overlay server restarted.
    await obs.call('SetInputSettings', { inputName: SOURCE, inputSettings: { url: 'about:blank' } });
    await new Promise((r) => setTimeout(r, 600));
    await obs.call('SetInputSettings', { inputName: SOURCE, inputSettings: settings });
    console.log(`[obs] hard-reloaded existing "${SOURCE}" -> ${OVERLAY_URL}`);
  } else {
    await obs.call('CreateInput', {
      sceneName: scene,
      inputName: SOURCE,
      inputKind: browserKind,
      inputSettings: settings,
      sceneItemEnabled: true,
    });
    console.log(`[obs] created "${SOURCE}" in scene "${scene}" -> ${OVERLAY_URL}`);
  }

  // Route the browser source audio to the stream (monitor + output).
  try {
    await obs.call('SetInputAudioMonitorType', {
      inputName: SOURCE,
      monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT',
    });
    console.log('[obs] audio monitor: MONITOR_AND_OUTPUT');
  } catch (e) {
    console.log('[obs] audio monitor set skipped:', e.message);
  }

  await obs.disconnect();
  console.log('[obs] done.');
})().catch((e) => {
  console.error('[obs] FAILED:', e.message);
  process.exit(1);
});
