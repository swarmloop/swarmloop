import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SettingsBody } from '@contract/api';
import { LanguageSetting } from './language-setting';

const picker = (): HTMLElement => screen.getByRole('combobox', { name: 'Language agents write in' });

function show(draft: SettingsBody = {}): ReturnType<typeof vi.fn> {
  const onChange = vi.fn();
  render(<LanguageSetting draft={draft} onChange={onChange} />);
  return onChange;
}

describe('LanguageSetting', () => {
  it('shows English when nothing is saved, and a saved language by its own name', () => {
    show();
    expect(picker()).toHaveTextContent('English');
  });

  it('shows the saved language', () => {
    show({ language: 'uk' });
    expect(picker()).toHaveTextContent('Українська');
  });

  it('lists the thirteen languages by their own names, in the order of the list', async () => {
    show();
    await userEvent.setup({ delay: null }).click(picker());
    const names = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(names).toEqual([
      'English',
      'Čeština',
      'Deutsch',
      'Español',
      'Français',
      'Italiano',
      'Nederlands',
      'Polski',
      'Português',
      'Українська',
      '中文 (简体)',
      '日本語',
      '한국어',
    ]);
  });

  it('sets the language on a pick and keeps the agents of the draft', async () => {
    const agents = { main: { plan: [{ runtime: 'claude', model: 'opus' }] } };
    const onChange = show({ agents });
    const user = userEvent.setup({ delay: null });
    await user.click(picker());
    await user.click(screen.getByRole('option', { name: 'Українська' }));
    expect(onChange).toHaveBeenCalledWith({ agents, language: 'uk' });
  });

  it('says that what goes into a repository stays in English', () => {
    show();
    expect(screen.getByText(/stay in English/)).toBeInTheDocument();
  });
});
