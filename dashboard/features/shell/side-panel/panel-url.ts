/** The one panel the dashboard can show beside the page. */
export type Panel = { kind: 'planner'; backlog: string | null; about: string | null };

type PanelWords = Record<'planner' | 'about', string | null>;

/** Reads the open panel from the URL's query words. */
export function panelOf(words: URLSearchParams): Panel | null {
  const planner = words.get('planner');
  if (planner === null) {
    return null;
  }
  const about = words.get('about');
  return { kind: 'planner', backlog: planner === '' ? null : planner, about: about === '' ? null : about };
}

/** The query words that say a panel is open; a closed panel removes both. */
export function panelWords(panel: Panel | null): PanelWords {
  if (panel === null) {
    return { planner: null, about: null };
  }
  return { planner: panel.backlog ?? '', about: panel.about };
}
