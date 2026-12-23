export const hero = `// The hero's AS3 calls showChatBubble("Hello") when it is clicked.
// Hook the method: every call from now on runs this in its place.
movie.hook("demo.Hero", "showChatBubble", (call) => {
  console.log("Intercepting showChatBubble");
  return call.original(\`\${call.args[0]} from hook!\`);
});

// Create a character from the SWF's AS3 class.
const hero = movie.create("demo.Hero", 240, 120);
hero.buttonMode = true;
movie.root.addChild(hero);

// Move a little closer to the pointer each frame.
const stage = hero.stage!;
let x = hero.x;
let y = hero.y;
movie.on(stage, "mouseMove", () => {
  x = Math.max(40, Math.min(stage.stageWidth - 40, stage.mouseX));
  y = Math.max(46, Math.min(stage.stageHeight - 46, stage.mouseY));
});

const speed = 0.1;
let time = 0;
movie.onFrame(() => {
  time += 0.08;
  const bob = Math.sin(time) * 8;
  hero.move((x - hero.x) * speed, (y + bob - hero.y) * speed);
});

const glow = movie.create("flash.filters.GlowFilter", 0x30fff3, 1, 18, 18, 2);
const filters = movie.create("Array", glow);
let glowing = false;
movie.on(hero, "click", () => {
  glowing = !glowing;
  hero.filters = glowing ? filters : null;
  console.log("Glow", glowing ? "on" : "off");
});

console.log("Move your mouse. Click the hero to say hello through the hook and toggle the glow.");
`;

export const saucer = `// Find a named clip on the AS2 timeline.
const ship = movie.root.ship as Avm1Clip & {
  blur: { blurX: number; blurY: number };
  toggleBlur(): void;
};

// The SWF supplies the filter and the AS2 function.
ship.blur.blurX = 14;
ship.blur.blurY = 4;
movie.on(ship, "onRelease", () => ship.toggleBlur());

// Run this in place of the clip's function, then the function itself.
movie.hook(ship, "toggleBlur", (call) => {
  console.log("Intercepting toggleBlur");
  return call.original();
});

let time = 0;
movie.onFrame(() => {
  time += 0.04;
  ship._x = 240 + Math.sin(time) * 130;
  ship._y = 130 + Math.cos(time * 2) * 20;
});

console.log("Flying clip:", ship._name);
console.log("Click the saucer to toggle the blur.");
`;

export function starter(avm1: boolean): string {
  if (avm1) {
    return `// Access named clips with movie.root.clipName.
const root = movie.root;
console.log("Frames:", root._totalframes);

movie.onFrame(() => {
  // Try changing root._x or root._alpha here.
});
`;
  }

  return `// Inspect the SWF's classes and root timeline.
console.log("Root:", movie.describe(movie.root).name);
console.log("Definitions:", movie.getDefinitionNames());

movie.onFrame(() => {
  // Try changing movie.root.x or movie.root.alpha here.
});
`;
}
