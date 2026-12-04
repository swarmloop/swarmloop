/** The one panel the dashboard can show beside the page. */
export type Panel =
  { kind: 'planner'; backlog: string | null; about: string | null } | { kind: 'brief'; runKey: string };

type PanelWords = Record<'brief' | 'planner' | 'about', string | null>;

/** Reads the open panel from the URL's query words; the brief wins when both are there. */
export function panelOf(words: URLSearchParams): Panel | null {
  const brief = words.get('brief');
  if (brief !== null && brief !== '') {
    return { kind: 'brief', runKey: brief };
  }
  const planner = words.get('planner');
  if (planner === null) {
    return null;
  }
  const about = words.get('about');
  return { kind: 'planner', backlog: planner === '' ? null : planner, about: about === '' ? null : about };
}

/** The query words that say a panel is open; a closed panel removes all three. */
export function panelWords(panel: Panel | null): PanelWords {
  if (panel === null) {
    return { brief: null, planner: null, about: null };
  }
  if (panel.kind === 'brief') {
    return { brief: panel.runKey, planner: null, about: null };
  }
  return { brief: null, planner: panel.backlog ?? '', about: panel.about };
}
