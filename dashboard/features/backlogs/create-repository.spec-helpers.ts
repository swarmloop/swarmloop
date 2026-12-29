import { act, screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { createRepository, listRemote } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';

/** The host lets the person create `payments` in `acme`: call before the dialog reads the remote list. */
export function allowCreatingPayments(): void {
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [{ host: 'github', login: 'acme', kind: 'organization' }],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(createRepository).mockImplementation(async () => {
    act(() =>
      receive('command', {
        commandId: 'c1',
        part: {
          view: {
            commandId: 'c1',
            type: 'create-repository',
            state: 'succeeded',
            error: null,
            value: {
              host: 'github',
              owner: 'acme',
              name: 'payments',
              visibility: 'private',
              defaultBranch: 'main',
              cloned: true,
            },
          },
        },
      }),
    );
    return { commandId: 'c1' };
  });
}

/** Creates `payments` with the dialog's New repository, Name and Create, so ProjectPicker picks it. The caller waits for the result. */
export async function createPaymentsThroughPicker(user: UserEvent): Promise<void> {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'New repository' }).hasAttribute('disabled')).toBe(false),
  );
  await user.click(screen.getByRole('button', { name: 'New repository' }));
  await user.click(await screen.findByRole('textbox', { name: 'Name' }));
  await user.paste('payments');
  await user.click(screen.getByRole('button', { name: 'Create' }));
}
