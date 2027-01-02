/** The fields of a task that the graph reads. */
interface GraphTask {
  slug: string;
  depends: string[];
}

function words(start: string, path: string[]): string {
  return [start, ...path].join(' -> ');
}

/** One dependency cycle through the tasks in words, or null. A walk from each task in plan order. */
export function findCycle(tasks: GraphTask[]): string | null {
  const bySlug = new Map(tasks.map((task) => [task.slug, task]));
  const done = new Set<string>();
  const walk = (id: string, path: string[]): string | null => {
    if (path.includes(id)) return words(path[path.indexOf(id)], [...path.slice(path.indexOf(id) + 1), id]);
    if (done.has(id)) return null;
    for (const next of bySlug.get(id)?.depends ?? []) {
      const found = walk(next, [...path, id]);
      if (found) return found;
    }
    done.add(id);
    return null;
  };
  for (const task of tasks) {
    const found = walk(task.slug, []);
    if (found) return found;
  }
  return null;
}

/** The first dependency path in words that comes back to `slug`, or null when none does. */
export function cycleFrom(slug: string, tasks: GraphTask[]): string | null {
  const bySlug = new Map(tasks.map((task) => [task.slug, task]));
  const seen = new Set<string>();
  const walk = (id: string, path: string[]): string | null => {
    for (const next of bySlug.get(id)?.depends ?? []) {
      if (next === slug) return words(slug, [...path, next]);
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(slug, []);
}
