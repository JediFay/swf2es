import assert from "node:assert/strict";
import { avm1Capture } from "../avm1-capture.ts";
import { withPage } from "../player/chrome.ts";
import { decodePng } from "../player/image.ts";

const bytes = [...avm1Capture()];
const { exception, value } = await withPage(
  "runSwf",
  async (evaluate, send) => {
    const result = await evaluate<boolean>(`(async () => {
    const { configure } = await import('@swf2es/web');
    configure({ cache: false });
    const tracks = [], traces = [], errors = [];
    let requests = 0, denied = false;
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = async (...args) => {
      requests++;
      if (denied) throw new DOMException('Denied', 'NotAllowedError');
      const stream = await open(...args);
      tracks.push(...stream.getTracks());
      return stream;
    };
    console.log = (...args) => traces.push(args.join(' '));
    console.error = (...args) => errors.push(args.join(' '));
    const p = document.createElement('swf2es-player');
    p.setAttribute('allowscriptaccess', 'always');
    p.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:240px';
    document.body.append(p);
    const load = () => p.load(Uint8Array.from(${JSON.stringify(bytes)}));
    const check = (ok, why) => {
      if (!ok) throw new Error(why + ': ' + traces.join('; ') + ' errors: ' + errors.join('; '));
    };
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const wait = async (condition, label) => {
      const until = performance.now() + 10000;
      while (!condition()) {
        check(performance.now() < until, label);
        await pause(25);
      }
    };
    const live = () => tracks.filter(t => t.readyState === 'live').length;
    const both = (status, muted) => ['Camera', 'Microphone'].every(kind =>
      traces.includes('status ' + kind + '.' + status + ' Status ' + muted));
    p.setAttribute('allowcapture', 'false');
    await load();
    check(traces.includes('devices 0 0 true true'), 'disabled devices');
    p.removeAttribute('allowcapture');
    await load();
    check(traces.includes('identity true true true true true true'), 'get and names');
    check(traces.includes('defaults true 160 120 15 2000 true 50 8 2000'), 'defaults');
    check(traces.includes('settings 1234 80 300 65 22 400 true'), 'settings');
    check(!requests, 'lookup or settings opened a device');
    p.captureCommand('attach');
    await wait(() => live() === 2 && both('Unmuted', false), 'grant');
    await wait(() => traces.includes('camera true true true true') && traces.includes('microphone true true'), 'activity');
    await pause(300);
    globalThis.finishCapture = async () => {
      p.captureCommand('detach');
      await wait(() => !live(), 'detach');
      p.captureCommand('clear');
      p.captureCommand('attach');
      await wait(() => tracks.length === 4 && live() === 2, 'reattach');
      await wait(() => traces.filter(t => t === 'camera true true true true').length === 2 &&
        traces.filter(t => t === 'microphone true true').length === 2, 'new activity after reattachment');
      check(traces.filter(t => t.startsWith('status ')).length === 2, 'duplicate grant');
      p.setAttribute('allowcapture', 'false');
      await wait(() => !live() && both('Muted', true), 'revoke');
      p.captureCommand('attach');
      await pause(200);
      check(requests === 4, 'reopened after Stop');
      p.removeAttribute('allowcapture');
      denied = true;
      traces.length = 0;
      await load();
      p.captureCommand('attach');
      await wait(() => both('Muted', true), 'denial');
      check(!live() && requests === 6 && !errors.length, 'denied devices');
      p.destroy();
      p.remove();
      return true;
    };
    return true;
  })()`);
    assert.equal(result.exception, null, result.exception ?? "browser exception");
    const shot = (await send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width: 320, height: 240, scale: 1 },
    })) as { data: string };
    const frame = decodePng(new Uint8Array(Buffer.from(shot.data, "base64")));
    assert.ok(
      frame.data.some((v, i) => i % 4 === 0 && v !== frame.data[i + 1]),
      "no camera image",
    );
    return evaluate<boolean>("finishCapture()");
  },
  false,
  {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
    timeout: 50000,
  },
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, true);
console.log("AVM1 capture: lookup, preview, activity, detach, Stop and denial passed");
