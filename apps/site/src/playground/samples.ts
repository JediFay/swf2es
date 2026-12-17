export const hero = `// Create a character from the SWF's AS3 class.
type Hero = MovieObject & {
  move(dx: number, dy: number): void;
};

const hero = movie.create<Hero>("demo.Hero", 240, 120);
movie.root.addChild(hero);

let time = 0;
movie.onFrame(() => {
  time += 0.08;
  hero.y = 120 + Math.sin(time) * 18;
});

movie.on(hero, "click", () => {
  hero.move(30, 0);
  if (hero.x > 440) {
    hero.x = 40;
  }
  console.log("Hero moved to", hero.x);
});

console.log("Click the hero to move it.");
`;

export const saucer = `// Find a named clip on the AS2 timeline.
const ship = movie.root.ship as Avm1Clip;

let time = 0;
movie.onFrame(() => {
  time += 0.04;
  ship._x = 240 + Math.sin(time) * 130;
  ship._y = 130 + Math.cos(time * 2) * 20;
});

console.log("Flying clip:", ship._name);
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
