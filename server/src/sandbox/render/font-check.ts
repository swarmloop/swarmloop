export interface FontFace {
  family: string;
  /** `FontFace.status` of the browser: unloaded, loading, loaded or error. */
  status: string;
}

/** The family names of the faces a page asked for that failed to load, each once. A face the page never used stays unloaded and is not a failure. */
export function missingFonts(faces: FontFace[]): string[] {
  return [...new Set(faces.filter((face) => face.status === 'error').map((face) => face.family))];
}
