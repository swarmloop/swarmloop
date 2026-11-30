export interface FontFace {
  family: string;
  /** `FontFace.status` of the browser: unloaded, loading, loaded or error. */
  status: string;
}

/** The family names of the faces a page asked for that did not load, each once. */
export function missingFonts(faces: FontFace[]): string[] {
  return [...new Set(faces.filter((face) => face.status !== 'loaded').map((face) => face.family))];
}
