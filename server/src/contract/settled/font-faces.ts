import { limitSeconds, waitWithinLimit, type WaitingPage } from './busy-marks';
import { atSize, sizeName, type PageSize } from './page-size';
import { readWithin, type WaitBudget } from './wait-budget';

export interface FontFace {
  family: string;
  /** `FontFace.status` of the browser: unloaded, loading, loaded or error. */
  status: string;
  /** The face names no file, only local fonts: a fallback the renderer may lack, not a font the project ships. */
  local?: boolean;
}

/** The family names of the faces a page asked for that failed to load, each once. A face the page never used stays unloaded and is not a failure. */
export function missingFonts(faces: FontFace[]): string[] {
  return [...new Set(faces.filter((face) => face.status === 'error' && !face.local).map((face) => face.family))];
}

/** True when the faces the page asked for are not loading any more. Runs in the page, so it is self-contained. */
export function fontsSettled(): boolean {
  return document.fonts.status === 'loaded';
}

/** Reports each declared face's own status. Runs in the page, after its fonts settled. */
export function declaredFaces(): FontFace[] {
  const unquoted = (family: string): string => family.replace(/^["']|["']$/g, '');
  // A face whose source names no file (a `local()` fallback, as next/font declares) is not something the project ships.
  const local = new Set<string>();
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSFontFaceRule && !rule.style.getPropertyValue('src').includes('url(')) {
          local.add(unquoted(rule.style.getPropertyValue('font-family')));
        }
      }
    } catch {
      // A sheet of another origin cannot be read; its faces are judged by their status alone.
    }
  }
  return [...document.fonts].map((face) => ({
    family: face.family,
    status: face.status,
    local: local.has(unquoted(face.family)),
  }));
}

/** The font line when the page's fonts are still loading after the limit, or when a face the page asked for did not load, or null. */
export async function fontFailure(page: WaitingPage, size?: PageSize, budget?: WaitBudget): Promise<string | null> {
  const unsettled = await waitWithinLimit(
    page,
    fontsSettled,
    `the page's fonts are still loading after ${limitSeconds(budget)}${atSize(size)}`,
    budget,
  );
  if (unsettled !== null) {
    return unsettled;
  }
  const read = (): Promise<FontFace[]> => page.evaluate(declaredFaces);
  const faces = budget ? await readWithin(budget, read) : { answered: true as const, value: await read() };
  if (!faces.answered) {
    return `the page did not answer the read of its font faces within ${faces.waitedMs / 1000} s${atSize(size)}`;
  }
  const missing = missingFonts(faces.value);
  if (missing.length === 0) {
    return null;
  }
  return `font did not load: ${missing.join(', ')}${size ? ` (at ${sizeName(size)})` : ''}`;
}
