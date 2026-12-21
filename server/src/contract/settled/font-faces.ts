import { sizeName, type PageSize } from './page-size';

export interface FontFace {
  family: string;
  /** `FontFace.status` of the browser: unloaded, loading, loaded or error. */
  status: string;
  /** The face names no file, only local fonts: a fallback the renderer may lack, not a font the project ships. */
  local?: boolean;
}

/** The part of a page the font check needs: the faces the page declares, read in the page. */
export interface FontPage {
  evaluate(script: () => Promise<FontFace[]>): Promise<FontFace[]>;
}

/** The family names of the faces a page asked for that failed to load, each once. A face the page never used stays unloaded and is not a failure. */
export function missingFonts(faces: FontFace[]): string[] {
  return [...new Set(faces.filter((face) => face.status === 'error' && !face.local).map((face) => face.family))];
}

/** Waits until the faces the page asked for settled, then reports each declared face's own status. Runs in the page. */
export async function declaredFaces(): Promise<FontFace[]> {
  await document.fonts.ready;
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

/** The font line when a face the page asked for did not load, or null. */
export async function fontFailure(page: FontPage, size?: PageSize): Promise<string | null> {
  const missing = missingFonts(await page.evaluate(declaredFaces));
  if (missing.length === 0) {
    return null;
  }
  return `font did not load: ${missing.join(', ')}${size ? ` (at ${sizeName(size)})` : ''}`;
}
