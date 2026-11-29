/** What a request wrote to the cache, by the length of the cache it went to. */
export interface FinalCacheWrite {
  fiveMinute: number;
  oneHour: number;
}

/** One model's usage as a CLI reports it for the launch. `model` is null when the CLI names none: the launch's model. */
export interface FinalModelUsage {
  model: string | null;
  /** The prompt tokens that were neither read from nor written to the cache. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** The cache writes by cache length, or null when the CLI does not report them. */
  cacheWriteSplit: FinalCacheWrite | null;
  output: number;
  /** The cost the CLI reports for this usage, or null when it reports none. */
  reportedUsd: number | null;
}

/** The launch's final usage that one stream line reports. */
export interface FinalUsage {
  models: FinalModelUsage[];
  /**
   * True when the figures cover the whole chat session, as a resumed chat's total does, so that the chat's earlier
   * totals are taken off them. False when they cover only this launch.
   */
  ofSession: boolean;
}
