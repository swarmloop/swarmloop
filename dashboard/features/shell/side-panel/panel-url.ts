/** The one panel the dashboard can show beside the page: the planner, on the selected backlog. */
export type Panel = { kind: 'planner'; about: string | null };

type PanelWords = Record<'planner' | 'about', string | null>;

/** Reads the open panel from the URL's query words; the `planner` word only says the panel is open, whatever it holds. */
export function panelOf(words: URLSearchParams): Panel | null {
  if (!words.has('planner')) {
    return null;
  }
  const about = words.get('about');
  return { kind: 'planner', about: about === '' ? null : about };
}

/** The query words that say a panel is open; a closed panel removes both. */
export function panelWords(panel: Panel | null): PanelWords {
  if (panel === null) {
    return { planner: null, about: null };
  }
  return { planner: '', about: panel.about };
}
