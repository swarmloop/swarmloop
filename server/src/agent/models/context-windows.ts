import { runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { cellOf, modelSlug, readVendorPage, tableRows } from './vendor-page';

/** The context window of each model of every table that has a `model` and a `context window` column; the first row of a model wins. */
export function parseContextMarkdown(markdown: string): Record<string, number> {
  const contexts: Record<string, number> = {};
  for (const { header, cells } of tableRows(markdown)) {
    const model = cellOf(cells, header, /^model$/);
    const tokens = tokensOf(cellOf(cells, header, /context window/));
    if (!model || tokens === null) {
      continue;
    }
    const key = modelSlug(model);
    if (!Object.hasOwn(contexts, key)) {
      contexts[key] = tokens;
    }
  }
  return contexts;
}

/** Reads a runtime's context page, or null when it names none. A page that cannot be read, is not ok or holds no context window throws with the reason. */
export async function fetchContextTable(
  runtime: RuntimeName,
  fetchPage: typeof fetch = fetch,
): Promise<Record<string, number> | null> {
  const source = runtimeFor(runtime).contextSource;
  if (source === null) {
    return null;
  }
  const contexts = parseContextMarkdown(await readVendorPage(source, 'context page', fetchPage));
  if (Object.keys(contexts).length === 0) {
    throw new Error(`the context page ${source} holds no context window`);
  }
  return contexts;
}

/** `1M tokens` is 1000000 and `200K tokens` is 200000; a cell with no number and unit is none. */
function tokensOf(value: string | undefined): number | null {
  const match = value?.match(/(\d+(?:\.\d+)?)\s*([km])\b/i);
  if (!match) {
    return null;
  }
  const unit = match[2].toLowerCase() === 'm' ? 1_000_000 : 1_000;
  return Math.round(Number(match[1]) * unit);
}
