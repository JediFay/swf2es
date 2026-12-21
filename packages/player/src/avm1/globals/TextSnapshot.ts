// TextSnapshot's AS2 face, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/text_snapshot.rs and display_object/text.rs's
// TextSnapshot have it: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle
// LLC and Ruffle contributors. A snapshot is a clip's static texts' text,
// its direct children's in the order they are drawn, as it was when made:
// dynamic and input fields are not in it, nor the clip's grandchildren.
import { avm1 } from "@swf2es/runtime";
import { type Container, MovieClip } from "../../display/display.js";
import { StaticTextSnapshot, snapshotRangeEnd } from "../../text/snapshot.js";
import { hitSnapshot, type SnapshotRecord, snapshotRuns } from "../../text/snapshot-geometry.js";

interface SnapshotHost {
  levelOf(d: Container): number | null;
  level(n: number): MovieClip | null;
}

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

class Snapshot extends StaticTextSnapshot {
  private readonly levelNumber: number | null;

  constructor(
    clip: MovieClip,
    private readonly host: SnapshotHost,
  ) {
    let level: number | null = null;
    for (let o: Container | null = clip; o && level === null; o = o.parent) {
      level = host.levelOf(o);
    }

    super(level === null ? null : host.level(level), clip, true);
    this.levelNumber = level;
  }

  get root(): MovieClip | null {
    return this.levelNumber === null ? null : this.host.level(this.levelNumber);
  }

  getText(from: number, to: number, newlines: boolean): string {
    if (!this.owner(this.root)) {
      return "";
    }

    const start = Math.max(0, Math.min(from, this.text.length - 1));
    const end = Math.max(start + 1, Math.min(snapshotRangeEnd(to), this.text.length));
    return this.read(start, end, newlines);
  }
}

const record: SnapshotRecord<Obj> = (indexInRun, selected, g, m, box) => {
  // Flash's records have no prototype and enumerate the fields in reverse insertion order.
  const row = new avm1.Avm1Object();
  row.define("font", g.font.name, 0);
  row.define("color", g.color >>> 0, 0);
  row.define("indexInRun", indexInRun, 0);
  row.define("height", g.height / 20, 0);
  row.define("matrix_a", m.a, 0);
  row.define("matrix_b", m.b, 0);
  row.define("matrix_c", m.c, 0);
  row.define("matrix_d", m.d, 0);
  row.define("matrix_tx", box.x, 0);
  row.define("matrix_ty", box.y, 0);
  row.define("selected", selected, 0);
  row.define("corner0x", box.x0, 0);
  row.define("corner0y", box.y0, 0);
  row.define("corner1x", box.x1, 0);
  row.define("corner1y", box.y1, 0);
  row.define("corner2x", box.x2, 0);
  row.define("corner2y", box.y2, 0);
  row.define("corner3x", box.x3, 0);
  row.define("corner3y", box.y3, 0);

  return row;
};

/** `TextSnapshot`. */
export function textSnapshotClass(realm: avm1.Realm, host: SnapshotHost): Obj {
  const snapshots = new WeakMap<Obj, Snapshot>();
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    // Of a clip given alone; anything else makes a snapshot of nothing, whose methods give undefined.
    (self, args) => {
      const target = args.length === 1 ? args[0] : undefined;
      const clip = target instanceof avm1.Avm1Object ? target.display?.target : undefined;
      if (clip instanceof MovieClip) {
        const snapshot = new Snapshot(clip, host);
        if (snapshot.valid) {
          snapshots.set(self, snapshot);
        }
      }

      return self;
    },
    () => undefined,
  );
  const method = (name: string, f: (s: Snapshot, args: Value[], v: number) => Value) =>
    proto.define(
      name,
      realm.method((self, args, v) => {
        const s = snapshots.get(self);
        return s === undefined ? undefined : f(s, args, v);
      }),
      avm1.VERSION_6,
    );

  method("getCount", (s, args) => (args.length === 0 ? s.text.length : undefined));
  method("setSelected", (s, args, v) => {
    if (args.length === 3) {
      const begin = avm1.toNumber(args[0], v) | 0;
      const end = avm1.toNumber(args[1], v) | 0;
      s.setSelected(s.root, begin, end, avm1.toBoolean(args[2], v));
    }

    return undefined;
  });
  method("getSelected", (s, args, v) => {
    if (args.length !== 2) {
      return undefined;
    }

    const begin = avm1.toNumber(args[0], v) | 0;
    const end = avm1.toNumber(args[1], v) | 0;
    return s.getSelected(s.root, begin, end);
  });
  method("getText", (s, args, v) =>
    args.length < 2 || args.length > 3
      ? undefined
      : s.getText(
          avm1.toNumber(args[0], v) | 0,
          avm1.toNumber(args[1], v) | 0,
          avm1.toBoolean(args[2], v),
        ),
  );
  method("getSelectedText", (s, args, v) =>
    args.length <= 1 ? s.getSelectedText(s.root, avm1.toBoolean(args[0], v)) : undefined,
  );
  method("hitTestTextNearPos", (s, args, v) => {
    if (args.length < 2 || args.length > 3) {
      return undefined;
    }

    const x = avm1.toNumber(args[0], v);
    const y = avm1.toNumber(args[1], v);
    const distance = args.length === 3 ? avm1.toNumber(args[2], v) : 0;
    return hitSnapshot(s, s.root, x, y, distance);
  });
  method("findText", (s, args, v) =>
    args.length !== 3
      ? undefined
      : s.findText(
          avm1.toNumber(args[0], v) | 0,
          avm1.stringOf(args[1], v),
          avm1.toBoolean(args[2], v),
        ),
  );
  method("setSelectColor", (s, args, v) => {
    if (args.length === 1) {
      const color = avm1.toNumber(args[0], v) >>> 0;
      s.setSelectColor(s.root, color);
    }

    return undefined;
  });
  method("getTextRunInfo", (s, args, v) => {
    if (args.length !== 2) {
      return undefined;
    }

    const from = avm1.toNumber(args[0], v) | 0;
    const to = avm1.toNumber(args[1], v) | 0;
    const runs = snapshotRuns(s, s.root, from, to, record);

    return realm.newArray(runs, v);
  });
  return constr;
}
