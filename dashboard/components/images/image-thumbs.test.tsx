import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ImageThumbs } from './image-thumbs';

const images = [
  { path: '/files/run-1/images/checks/1/home-1440x900.png', label: 'Home, 1440 by 900' },
  { path: '/files/run-1/images/checks/1/home-390x844.png', label: 'Home, 390 by 844' },
];

describe('ImageThumbs', () => {
  it('shows one thumbnail per path with its words', () => {
    render(<ImageThumbs images={images} />);

    expect(screen.getByRole('button', { name: 'Home, 1440 by 900' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Home, 390 by 844' })).toBeInTheDocument();
    const sources = document.querySelectorAll('img');
    expect(sources[0]).toHaveAttribute('src', '/swarmloop-api/files/run-1/images/checks/1/home-1440x900.png');
  });

  it('shows nothing without pictures', () => {
    const { container } = render(<ImageThumbs images={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('opens a picture full size in a dialog and closes it', async () => {
    render(<ImageThumbs images={images} />);

    await userEvent.click(screen.getByRole('button', { name: 'Home, 390 by 844' }));
    const dialog = screen.getByRole('dialog', { name: 'Home, 390 by 844' });
    expect(within(dialog).getByRole('img', { name: 'Home, 390 by 844' })).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/checks/1/home-390x844.png',
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the picture that was clicked within its series', async () => {
    render(<ImageThumbs images={images} />);

    await userEvent.click(screen.getByRole('button', { name: 'Home, 390 by 844' }));

    expect(within(screen.getByRole('dialog')).getByText('2 of 2')).toBeInTheDocument();
  });
});
