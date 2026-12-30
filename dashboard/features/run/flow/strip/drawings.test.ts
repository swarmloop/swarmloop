import { describe, expect, it } from 'vitest';
import { theme } from '../../../../lib/appearance/theme';
import { SCENES } from './drawings';

type Block = Record<string, string>;

const overrides = theme.components?.MuiCssBaseline?.styleOverrides as { '[data-light]': Block; '[data-dark]': Block };

const markup = Object.values(SCENES).map((scene) => scene.__html);

describe('robot strip drawings', () => {
  it('draws every scene with the robot colours of the theme, never a literal hex colour', () => {
    for (const html of markup) {
      expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    }
  });

  it('uses only robot variables that both schemes of the theme define', () => {
    const used = new Set(markup.flatMap((html) => [...html.matchAll(/var\((--robot-[a-z-]+)\)/g)].map((m) => m[1])));

    expect(used.size).toBeGreaterThan(0);
    for (const name of used) {
      expect(overrides['[data-light]']).toHaveProperty(name);
      expect(overrides['[data-dark]']).toHaveProperty(name);
    }
  });

  it('keeps each scene inside its clip', () => {
    for (const html of markup) {
      expect(html).toMatch(/^<clipPath id="robot-clip">.*<g clip-path="url\(#robot-clip\)">/);
    }
  });
});
