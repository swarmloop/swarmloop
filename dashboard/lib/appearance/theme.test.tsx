import { render, screen } from '@testing-library/react';
import CssBaseline from '@mui/material/CssBaseline';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';
import type { TaskEntry } from '@contract/api';
import { TaskRow } from '../../features/run/flow/run-screen/task/row';
import { statusColor, theme } from './theme';

const task: TaskEntry = {
  id: 't1',
  index: 0,
  title: 'Add the column',
  files: [],
  proof: '',
  depends: [],
  status: 'running',
  run: { key: 'run-1-t1', state: 'working', currentStep: 'implement', usd: 0, durationMs: 0 },
};

function renderThemed(children: React.ReactNode) {
  return render(
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {children}
    </ThemeProvider>,
  );
}

describe('dashboard loading placeholders', () => {
  it('marks a skeleton as busy, so a render can tell a page that still loads', () => {
    renderThemed(<Skeleton aria-label="Loading the step" />);
    expect(screen.getByLabelText('Loading the step')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('dashboard link style', () => {
  it('gives a plain anchor the primary color and no underline', () => {
    renderThemed(<a href="/somewhere">plain</a>);

    const style = getComputedStyle(screen.getByRole('link', { name: 'plain' }));
    expect(style.color).toBe('var(--mui-palette-primary-main)');
    expect(style.textDecoration).toBe('none');
  });

  it('gives a MUI Link the primary color and no underline until hover', () => {
    renderThemed(<Link href="/somewhere">mui</Link>);

    const style = getComputedStyle(screen.getByRole('link', { name: 'mui' }));
    expect(style.color).toBe('var(--mui-palette-primary-main)');
    expect(style.textDecoration).toBe('none');
  });

  it('leaves a run row that styles its own anchor with color inherit', () => {
    renderThemed(
      <ul>
        <TaskRow now={0} task={task} dependents={[]} onSkip={vi.fn()} />
      </ul>,
    );

    expect(getComputedStyle(screen.getByRole('link', { name: 'Open run Add the column' })).color).toBe('inherit');
  });
});

describe('touch size below md', () => {
  const below = theme.breakpoints.down('md');
  const roots = [
    'MuiButton',
    'MuiIconButton',
    'MuiToggleButton',
    'MuiTab',
    'MuiListItemButton',
    'MuiMenuItem',
  ] as const;

  function resolved(name: (typeof roots)[number]): Record<string, unknown> {
    const root = theme.components?.[name]?.styleOverrides?.root as (props: {
      theme: typeof theme;
    }) => Record<string, unknown>;
    return root({ theme });
  }

  it.each(roots)('gives the root of %s a 40 px minimum height below md only', (name) => {
    const style = resolved(name);
    expect(style[below]).toMatchObject({ minHeight: 40 });
    expect(style).not.toHaveProperty('minHeight');
  });

  it('gives an icon button a 40 px minimum width too', () => {
    expect(resolved('MuiIconButton')[below]).toMatchObject({ minWidth: 40 });
  });

  it('keeps a button label on one line', () => {
    expect(resolved('MuiButton')).toMatchObject({ whiteSpace: 'nowrap' });
  });
});

describe('returned colour', () => {
  const overrides = theme.components?.MuiCssBaseline?.styleOverrides as {
    '[data-light]': Record<string, string>;
    '[data-dark]': Record<string, string>;
  };

  const schemes = (theme as unknown as { colorSchemes: Record<string, { palette: { info: { main: string } } }> })
    .colorSchemes;

  it.each([
    ['light', '[data-light]'],
    ['dark', '[data-dark]'],
  ] as const)('takes the info colour in %s', (mode, selector) => {
    expect(overrides[selector]['--chart-returns']).toBe(schemes[mode].palette.info.main);
  });

  it('keeps a returned run on the returns token', () => {
    expect(statusColor('returned')).toBe('var(--chart-returns)');
  });
});

describe('page scrollbar', () => {
  it('keeps the vertical scrollbar on the page, so a modal that locks the scroll does not change the page width', () => {
    const overrides = theme.components?.MuiCssBaseline?.styleOverrides as { html: Record<string, string> };
    expect(overrides.html.overflowY).toBe('scroll');
  });
});

describe('robot strip colours', () => {
  const overrides = theme.components?.MuiCssBaseline?.styleOverrides as {
    '[data-light]': Record<string, string>;
    '[data-dark]': Record<string, string>;
  };
  const robotNames = (block: Record<string, string>): string[] =>
    Object.keys(block).filter((name) => name.startsWith('--robot-'));

  it('defines the same robot variables in both schemes', () => {
    expect(robotNames(overrides['[data-light]']).length).toBeGreaterThan(0);
    expect(robotNames(overrides['[data-light]'])).toEqual(robotNames(overrides['[data-dark]']));
  });

  it('differs only in the paper and the floor between the schemes', () => {
    const differing = robotNames(overrides['[data-light]']).filter(
      (name) => overrides['[data-light]'][name] !== overrides['[data-dark]'][name],
    );
    expect(differing.sort()).toEqual(['--robot-floor', '--robot-paper']);
  });
});

describe('surface tokens', () => {
  const schemes = (
    theme as unknown as {
      colorSchemes: Record<string, { palette: { surface: { panel: string; selected: string; running: string } } }>;
    }
  ).colorSchemes;

  it('resolves the panel, selected and running fills in the light scheme', () => {
    expect(schemes.light?.palette.surface).toEqual({ panel: '#efebe3', selected: '#e7e1d5', running: '#f6f3ed' });
  });

  it('resolves the panel, selected and running fills in the dark scheme', () => {
    expect(schemes.dark?.palette.surface).toEqual({ panel: '#221e19', selected: '#2f2a23', running: '#2a251f' });
  });
});
