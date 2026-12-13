import { flashAssembler, script } from "./avm1-script.ts";
import * as w from "./swf-writer.ts";

/** A stopped timeline with a placed video and a clip to play the microphone through. */
export function avm1Capture(auto = false) {
  const actions = script(
    `
    stop();
    var cam = Camera.get();
    var mic = Microphone.get();
    trace("devices " + Camera.names.length + " " + Microphone.names.length + " " + (cam == null) + " " + (mic == null));
    if (cam && mic) {
      trace("identity " + (cam == Camera.get(0)) + " " + (mic == Microphone.get(0)) + " " +
        (cam.name == Camera.names[0]) + " " + (mic.name == Microphone.names[0]) + " " +
        (Camera.get(999) == null) + " " + (Microphone.get(999) == null));
      trace("defaults " + cam.muted + " " + cam.width + " " + cam.height + " " + cam.fps + " " +
        cam.motionTimeOut + " " + mic.muted + " " + mic.gain + " " + mic.rate + " " + mic.silenceTimeOut);
      cam.setQuality(1234, 80);
      cam.setMode(320, 240, 15);
      cam.setMotionLevel(0, 300);
      mic.setGain(65);
      mic.setRate(22);
      mic.setSilenceLevel(0, 400);
      mic.setUseEchoSuppression(true);
      mic.gain = 11;
      trace("settings " + cam.bandwidth + " " + cam.quality + " " + cam.motionTimeOut + " " +
        mic.gain + " " + mic.rate + " " + mic.silenceTimeOut + " " + mic.useEchoSuppression);
      cam.onStatus = function(info) {
        trace("status " + info.code + " " + info.level + " " + this.muted);
      };
      mic.onStatus = cam.onStatus;
      cam.onActivity = function(active) {
        trace("camera " + active + " " + (this.activityLevel >= 0) + " " + (preview.width > 0) + " " + (preview.height > 0));
      };
      mic.onActivity = function(active) {
        trace("microphone " + active + " " + (this.activityLevel >= 0));
      };
      function attach() {
        preview.attachVideo(cam);
        speaker.attachAudio(mic);
      }
      ${
        auto
          ? "attach();"
          : `
      flash.external.ExternalInterface.addCallback("captureCommand", null, function(cmd) {
        if (cmd == "attach") {
          attach();
        } else if (cmd == "detach") {
          preview.attachVideo(null);
          speaker.attachAudio(false);
        } else if (cmd == "clear") {
          preview.clear();
        }
      });`
      }
    }
  `,
    8,
  )(flashAssembler())
    .end()
    .bytes();
  return w.swf({
    version: 8,
    width: 320,
    height: 240,
    frameCount: 1,
    tags: [
      w.fileAttributes(false),
      w.videoStream(1, 320, 240),
      w.sprite(2, 1, [w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 1, name: "preview" }),
      w.place({ depth: 2, character: 2, name: "speaker" }),
      w.doAction([...actions]),
      w.showFrame(),
      w.end(),
    ],
  });
}
