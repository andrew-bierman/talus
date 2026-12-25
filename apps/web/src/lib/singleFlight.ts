export type SingleFlight = <T>(key: string, task: () => Promise<T>) => Promise<T>;

// Joins repeat calls for a key to the one still running, so a double tap on a
// slow link cannot create the same waypoint or track twice.
export function createSingleFlight(): SingleFlight {
  const running = new Map<string, Promise<unknown>>();
  return <T,>(key: string, task: () => Promise<T>): Promise<T> => {
    const existing = running.get(key);
    if (existing) return existing as Promise<T>;
    const started = task().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  };
}
