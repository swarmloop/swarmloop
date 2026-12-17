import { DEFAULT_LANGUAGE, LANGUAGE_CODES, LANGUAGES, languageOf } from './languages';

describe('LANGUAGES', () => {
  it('lists the thirteen codes in the order of the page, English first and the default', () => {
    expect(LANGUAGE_CODES).toEqual(['en', 'cs', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'uk', 'zh', 'ja', 'ko']);
    expect(LANGUAGES[0].code).toBe(DEFAULT_LANGUAGE);
    expect(DEFAULT_LANGUAGE).toBe('en');
  });

  it('holds no language written right to left', () => {
    for (const code of ['ar', 'he', 'fa', 'ur']) {
      expect(LANGUAGE_CODES).not.toContain(code);
    }
  });
});

describe('languageOf', () => {
  it('gives the English name for the prompt and the own name for the page', () => {
    expect(languageOf('uk')).toEqual({ code: 'uk', english: 'Ukrainian', own: 'Українська' });
    expect(languageOf('zh').english).toBe('Chinese (Simplified)');
  });

  it('gives English for an unknown or a missing code', () => {
    expect(languageOf('xx').code).toBe('en');
    expect(languageOf(undefined).code).toBe('en');
  });
});
