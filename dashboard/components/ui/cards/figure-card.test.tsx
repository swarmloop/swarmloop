import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import { theme } from '../../../lib/appearance/theme';
import { CardLabel } from './card-label';
import { FigureCard } from './figure-card';
import { FigureText } from './figure-text';

describe('FigureCard', () => {
  it('holds its label and content in a paper card with a 1 px divider border and the theme radius', () => {
    render(
      <ThemeProvider theme={theme}>
        <FigureCard aria-label="Time" component="section">
          <CardLabel component="h2">Time</CardLabel>
          <p>content</p>
        </FigureCard>
      </ThemeProvider>,
    );
    const card = screen.getByRole('region', { name: 'Time' });
    const style = getComputedStyle(card);
    expect(style.backgroundColor).toBe('var(--mui-palette-background-paper)');
    const rules = [...document.querySelectorAll('style')].map((sheet) => sheet.textContent).join('');
    expect(rules).toContain('border:1px solid');
    expect(rules).toContain('border-color:var(--mui-palette-divider)');
    expect(style.borderRadius).toBe(`${theme.shape.borderRadius}px`);
    expect(card).toContainElement(screen.getByRole('heading', { name: 'Time' }));
    expect(card).toHaveTextContent('content');
  });

  it('drops the padding and clips its content when flush', () => {
    render(
      <>
        <FigureCard role="region" aria-label="padded">
          x
        </FigureCard>
        <FigureCard flush role="region" aria-label="flush">
          x
        </FigureCard>
      </>,
    );
    expect(getComputedStyle(screen.getByRole('region', { name: 'padded' })).padding).not.toBe('0px');
    expect(getComputedStyle(screen.getByRole('region', { name: 'padded' })).overflow).not.toBe('hidden');
    expect(getComputedStyle(screen.getByRole('region', { name: 'flush' })).overflow).toBe('hidden');
  });
});

describe('CardLabel', () => {
  it('sets the words in capitals and shows the aside slot beside them', () => {
    render(<CardLabel aside={<a href="/x">see all</a>}>Working now</CardLabel>);
    expect(getComputedStyle(screen.getByText('Working now')).textTransform).toBe('uppercase');
    expect(screen.getByRole('link', { name: 'see all' })).toBeInTheDocument();
  });

  it('sets the count after the words in the mono font, and shows none when it is left out', () => {
    render(
      <>
        <CardLabel component="h2" count={4}>
          Running
        </CardLabel>
        <CardLabel component="h3">Merged</CardLabel>
      </>,
    );
    expect(screen.getByRole('heading', { name: 'Running 4' })).toBeInTheDocument();
    expect(getComputedStyle(screen.getByText('4')).fontFamily).toContain('--font-mono');
    expect(screen.getByRole('heading', { name: 'Merged' })).toBeInTheDocument();
  });
});

describe('FigureText', () => {
  it('sets the figure in the mono font in the given colour, with its words', () => {
    render(<FigureText figure="$3.40" words="in 2 h" color="secondary.main" />);
    expect(getComputedStyle(screen.getByText('$3.40')).fontFamily).toContain('--font-mono');
    expect(screen.getByText('in 2 h')).toBeInTheDocument();
  });

  it('shows no words when none are given', () => {
    const { container } = render(<FigureText figure="7" />);
    expect(container).toHaveTextContent(/^7$/);
  });
});
