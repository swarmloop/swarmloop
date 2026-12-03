/** Whether an end is the memory cap's kill: exit 137 of a container with a cap, unless swarmloop killed it itself (its timeout or another of its limits, or a Stop). */
export function killedByMemoryCap(end: {
  exitCode: number;
  memoryCapBytes?: number;
  killedBySwarmloop: boolean;
  stopped: boolean;
}): boolean {
  return end.exitCode === 137 && end.memoryCapBytes !== undefined && !end.killedBySwarmloop && !end.stopped;
}
