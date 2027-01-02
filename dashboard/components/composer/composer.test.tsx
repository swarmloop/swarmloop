import { useState, type ReactElement } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uploadFile } from '../../lib/endpoints/endpoints';
import { Composer } from './composer';
import { FileChips } from './file-chips';

vi.mock('../../lib/endpoints/endpoints', () => ({ uploadFile: vi.fn() }));

function Harness({
  onSend,
  autoFocus,
}: {
  onSend: (text: string, ids: string[]) => void;
  autoFocus?: boolean;
}): ReactElement {
  const [value, setValue] = useState('');
  return (
    <Composer
      autoFocus={autoFocus}
      value={value}
      onChange={setValue}
      hint="goes into the plan"
      onSend={(text, files) =>
        onSend(
          text,
          files.map((file) => file.id),
        )
      }
      label="Message"
      sendLabel="Send"
    />
  );
}

const picture = (name = 'shot.png'): File => new File(['abc'], name, { type: 'image/png' });

beforeEach(() => {
  vi.mocked(uploadFile).mockReset();
  vi.mocked(uploadFile).mockImplementation((_file, name) => Promise.resolve({ id: `id-${name}`, name, size: 3 }));
});

describe('Composer', () => {
  it('is labelled, shows the hint and takes several lines', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness onSend={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Message' });

    await user.type(box, 'one{Enter}two');

    expect(box).toHaveValue('one\ntwo');
    expect(screen.getByText('goes into the plan')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeVisible();
  });

  it('sends with Ctrl+Enter and with Cmd+Enter, and not with a bare Enter', async () => {
    const user = userEvent.setup({ delay: null });
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'hello');

    await user.keyboard('{Enter}');
    expect(onSend).not.toHaveBeenCalled();
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{Meta>}{Enter}{/Meta}');

    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenLastCalledWith('hello\n', []);
  });

  it('keeps Send disabled while the box is empty and is reachable by keyboard', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness onSend={vi.fn()} autoFocus />);
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();

    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus();
  });

  it('takes no focus unless asked', () => {
    render(<Harness onSend={vi.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Message' })).not.toHaveFocus();
  });

  it('shows a dropped file as a chip, sends its id, and drops it when removed', async () => {
    const user = userEvent.setup({ delay: null });
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'see');

    fireEvent.drop(screen.getByRole('textbox', { name: 'Message' }), { dataTransfer: { files: [picture('a.txt')] } });
    expect(await screen.findByText('a.txt')).toBeVisible();
    fireEvent.drop(screen.getByRole('textbox', { name: 'Message' }), { dataTransfer: { files: [picture('b.txt')] } });
    await screen.findByText('b.txt');
    await user.click(screen.getByRole('img', { name: 'Remove a.txt' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.queryByText('a.txt')).toBeNull();
    expect(onSend).toHaveBeenCalledWith('see', ['id-b.txt']);
  });

  it('takes a pasted image as a chip and leaves pasted text to the field', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness onSend={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Message' });

    await user.click(box);
    await user.paste('plain words');
    expect(box).toHaveValue('plain words');
    expect(uploadFile).not.toHaveBeenCalled();

    fireEvent.paste(box, { clipboardData: { files: [picture()] } });
    expect(await screen.findByText('shot.png')).toBeVisible();
    expect(box).toHaveValue('plain words');
  });

  it('picks files with the paperclip', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness onSend={vi.fn()} />);

    await user.upload(screen.getByTestId('composer-file-input'), [picture('x.png'), picture('y.png')]);

    expect(await screen.findByText('x.png')).toBeVisible();
    expect(await screen.findByText('y.png')).toBeVisible();
  });

  it('shows the server reason for a refused file and attaches nothing', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(uploadFile).mockRejectedValue(new Error('A file can be at most 25 MB'));
    render(<Harness onSend={vi.fn()} />);

    await user.upload(screen.getByTestId('composer-file-input'), picture('big.bin'));

    expect(await screen.findByRole('alert')).toHaveTextContent('A file can be at most 25 MB');
    await waitFor(() => expect(screen.queryByText('big.bin')).toBeNull());
  });

  it('puts the send button into a send target, disabled while the text is empty', () => {
    const target = document.createElement('div');
    document.body.append(target);
    render(
      <Composer value="" onChange={vi.fn()} onSend={vi.fn()} label="Message" sendLabel="Send" sendTarget={target} />,
    );

    const send = screen.getByRole('button', { name: 'Send' });
    expect(target).toContainElement(send);
    expect(send).toBeDisabled();
    target.remove();
  });

  it('sends the text from a button in a send target', async () => {
    const user = userEvent.setup({ delay: null });
    const onSend = vi.fn();
    const target = document.createElement('div');
    document.body.append(target);
    render(
      <Composer
        value="hello"
        onChange={vi.fn()}
        onSend={onSend}
        label="Message"
        sendLabel="Send"
        sendTarget={target}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledWith('hello', []);
    target.remove();
  });

  it('opens a picture chip at its place among the attached pictures', async () => {
    const user = userEvent.setup({ delay: null });
    const files = [
      { id: 'a', name: 'one.png', size: 3, path: '/files/run-1/attachments/one.png' },
      { id: 'n', name: 'notes.pdf', size: 3, path: '/files/run-1/attachments/notes.pdf' },
      { id: 'b', name: 'two.png', size: 3, path: '/files/run-1/attachments/two.png' },
    ];
    render(<FileChips files={files} onRemove={vi.fn()} />);

    await user.click(screen.getByText('two.png'));

    expect(within(screen.getByRole('dialog', { name: 'two.png' })).getByText('2 of 2')).toBeInTheDocument();
  });

  it('opens a chip that has a path and still removes it with its cross', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemove = vi.fn();
    const files = [
      { id: 'a', name: 'shot.png', size: 3, path: '/files/run-1/attachments/shot.png' },
      { id: 'b', name: 'notes.pdf', size: 3, path: '/files/run-1/attachments/notes.pdf' },
      { id: 'c', name: 'plain.txt', size: 3 },
    ];
    render(<FileChips files={files} onRemove={onRemove} />);

    await user.click(screen.getByText('shot.png'));
    expect(screen.getByRole('dialog', { name: 'shot.png' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('notes.pdf').closest('a')).toHaveAttribute(
      'href',
      '/swarmloop-api/files/run-1/attachments/notes.pdf',
    );
    expect(screen.getByText('plain.txt').closest('a')).toBeNull();
    await user.click(screen.getByRole('img', { name: 'Remove notes.pdf' }));
    expect(onRemove).toHaveBeenCalledWith('b');
  });
});
