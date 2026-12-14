import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsView } from '@contract/views/settings';
import { saveRetention } from '../../lib/endpoints/endpoints';
import { settingsView } from '../../test/fixtures/settings-fixtures';
import { RetentionSetting } from './retention-setting';

vi.mock('../../lib/endpoints/endpoints', () => ({ saveRetention: vi.fn() }));

const show = (retention: SettingsView['retention']) => render(<RetentionSetting retention={retention} />);

beforeEach(() => {
  vi.mocked(saveRetention)
    .mockReset()
    .mockImplementation((days) => Promise.resolve({ ...settingsView(), retention: { days, canChange: true } }));
});

describe('RetentionSetting', () => {
  it('offers 3 days, 7 days, 30 days and Never, and shows the stored choice', async () => {
    const user = userEvent.setup({ delay: null });
    show({ days: 7, canChange: true });
    const select = screen.getByRole('combobox', { name: 'Keep finished runs for' });
    expect(select).toHaveTextContent('7 days');

    await user.click(select);
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['3 days', '7 days', '30 days', 'Never']);
  });

  it('saves the choice of an admin and shows the stored value', async () => {
    const user = userEvent.setup({ delay: null });
    show({ days: 7, canChange: true });
    await user.click(screen.getByRole('combobox', { name: 'Keep finished runs for' }));
    await user.click(screen.getByRole('option', { name: '30 days' }));
    expect(saveRetention).toHaveBeenCalledWith(30);
    expect(await screen.findByRole('combobox', { name: 'Keep finished runs for' })).toHaveTextContent('30 days');

    await user.click(screen.getByRole('combobox', { name: 'Keep finished runs for' }));
    await user.click(screen.getByRole('option', { name: 'Never' }));
    expect(saveRetention).toHaveBeenLastCalledWith(null);
  });

  it('shows the reason when the choice cannot be saved and keeps the old value', async () => {
    vi.mocked(saveRetention).mockRejectedValue(new Error('only an admin can change the retention'));
    const user = userEvent.setup({ delay: null });
    show({ days: 7, canChange: true });
    await user.click(screen.getByRole('combobox', { name: 'Keep finished runs for' }));
    await user.click(screen.getByRole('option', { name: '3 days' }));
    expect(await screen.findByText('only an admin can change the retention')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Keep finished runs for' })).toHaveTextContent('7 days');
  });

  it('is read only for a person who is not an admin', () => {
    show({ days: null, canChange: false });
    expect(screen.getByRole('combobox', { name: 'Keep finished runs for' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('combobox', { name: 'Keep finished runs for' })).toHaveTextContent('Never');
    expect(screen.getByText('Only an admin can change this.')).toBeInTheDocument();
  });
});
