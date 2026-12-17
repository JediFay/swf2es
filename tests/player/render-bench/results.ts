export interface Options {
  frames: number;
  branches: number;
  samples: number;
}

export interface Result {
  name: string;
  renderer: string;
  samples: number;
  cpu: number[];
  walk: number[];
  /** Includes a GPU completion wait; CPU timing excludes that wait. */
  completed: number[];
  pixels: number[];
  allocations: number;
  checks: number;
  /** First batch in ms and total draws, including that batch. */
  snapshots?: { first: number; cpu: number; gpu: number; reused: number };
}
