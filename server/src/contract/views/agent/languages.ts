/** A language agents can write in: its code, its English name for the prompt and its own name for the page. */
interface Language {
  code: string;
  english: string;
  own: string;
}

/** The languages a person can pick, in the order the page lists them. None is written right to left: the dashboard has no support for it. */
export const LANGUAGES = [
  { code: 'en', english: 'English', own: 'English' },
  { code: 'cs', english: 'Czech', own: 'Čeština' },
  { code: 'de', english: 'German', own: 'Deutsch' },
  { code: 'es', english: 'Spanish', own: 'Español' },
  { code: 'fr', english: 'French', own: 'Français' },
  { code: 'it', english: 'Italian', own: 'Italiano' },
  { code: 'nl', english: 'Dutch', own: 'Nederlands' },
  { code: 'pl', english: 'Polish', own: 'Polski' },
  { code: 'pt', english: 'Portuguese', own: 'Português' },
  { code: 'uk', english: 'Ukrainian', own: 'Українська' },
  { code: 'zh', english: 'Chinese (Simplified)', own: '中文 (简体)' },
  { code: 'ja', english: 'Japanese', own: '日本語' },
  { code: 'ko', english: 'Korean', own: '한국어' },
] as const satisfies readonly Language[];

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

export const DEFAULT_LANGUAGE: LanguageCode = 'en';

export const LANGUAGE_CODES: readonly LanguageCode[] = LANGUAGES.map((language) => language.code);

/** The language of a code; English for a missing or unknown code. */
export function languageOf(code?: string): Language {
  return LANGUAGES.find((language) => language.code === code) ?? LANGUAGES[0];
}
