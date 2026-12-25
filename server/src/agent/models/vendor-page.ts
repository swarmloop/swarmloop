/** Reads a vendor page as text. A page that cannot be read or is not ok throws with the reason. */
export async function readVendorPage(source: string, what: string, fetchPage: typeof fetch): Promise<string> {
  const response = await fetchPage(source, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`the ${what} ${source} answered ${response.status}`);
  }
  return response.text();
}

/** The rows of every markdown table of a page: the cells of a row with the lowercased header of its table. */
export function tableRows(markdown: string): { header: string[]; cells: string[] }[] {
  const rows: { header: string[]; cells: string[] }[] = [];
  let header: string[] | null = null;
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) {
      header = null;
      continue;
    }
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    if (!header) {
      header = cells.map((cell) => cell.toLowerCase());
      continue;
    }
    rows.push({ header, cells });
  }
  return rows;
}

/** The cell of the first column whose header matches the pattern, or undefined when the table has none. */
export function cellOf(cells: string[], header: string[], pattern: RegExp): string | undefined {
  const index = header.findIndex((name) => pattern.test(name));
  return index < 0 ? undefined : cells[index];
}

/** A model's name as a key: the markdown link, a parenthesis and the case are gone. */
export function modelSlug(name: string): string {
  const fast = /\bfast\b/i.test(name);
  const base = name
    .replace(/\(.*?\)/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return fast && !base.endsWith('-fast') ? `${base}-fast` : base;
}
