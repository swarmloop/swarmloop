import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { MilestoneSwitch } from './milestone-switch';

const scopes = overviewScopes();
const pills = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('MilestoneSwitch', () => {
  it('has the percent, not started and done words, and All milestones', () => {
    render(<MilestoneSwitch scope={scopes[0]} selected={scopes[0].milestones[1]} onSelect={vi.fn()} />);
    expect(pills()).toEqual(['M0 · done', 'M1 · 45%', 'M2 · not started', 'All milestones']);
  });

  it('a click calls the setter with the number', async () => {
    const onSelect = vi.fn();
    render(<MilestoneSwitch scope={scopes[0]} selected={null} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: 'M2 · not started' }));
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('a click on All milestones calls the setter with all', async () => {
    const onSelect = vi.fn();
    render(<MilestoneSwitch scope={scopes[0]} selected={scopes[0].milestones[1]} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: 'All milestones' }));
    expect(onSelect).toHaveBeenCalledWith('all');
  });

  it('marks All milestones when no milestone is selected', () => {
    render(<MilestoneSwitch scope={scopes[0]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'All milestones' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('draws the percent as its own part', () => {
    render(<MilestoneSwitch scope={scopes[0]} selected={scopes[0].milestones[1]} onSelect={vi.fn()} />);
    const percent = within(screen.getByRole('button', { name: 'M1 · 45%' })).getByText('45%');
    expect(percent).toBeInTheDocument();
    // A button lays its parts out as a flex row, which drops a space between them: the gap is a margin.
    expect(getComputedStyle(percent).marginLeft).toBe('4px');
  });

  it('puts a separator, hidden from assistive tech, before All milestones', () => {
    render(<MilestoneSwitch scope={scopes[0]} selected={null} onSelect={vi.fn()} />);
    const separator = screen.getByTestId('milestone-separator');
    expect(separator).toHaveAttribute('aria-hidden', 'true');
    const all = screen.getByRole('button', { name: 'All milestones' });
    expect(separator.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'M2 · not started' }).compareDocumentPosition(separator)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('renders nothing for All backlogs', () => {
    const { container } = render(<MilestoneSwitch scope={scopes[2]} selected={null} onSelect={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the Backlog items pill with its count after the milestone pills and before All milestones', () => {
    render(
      <MilestoneSwitch
        scope={scopes[0]}
        selected={null}
        onSelect={vi.fn()}
        items={{ count: 5, selected: false, onSelect: vi.fn() }}
      />,
    );
    expect(pills()).toEqual(['M0 · done', 'M1 · 45%', 'M2 · not started', 'Backlog items 5', 'All milestones']);
  });

  it('makes the Backlog items pill a drop place when it is given one', () => {
    render(
      <MilestoneSwitch
        scope={scopes[0]}
        selected={null}
        onSelect={vi.fn()}
        items={{ count: 0, selected: false, onSelect: vi.fn(), drop: { 'data-drag-group': 'tasks:items' } }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Backlog items 0' })).toHaveAttribute('data-drag-group', 'tasks:items');
  });

  it('shows no Backlog items pill without items', () => {
    render(<MilestoneSwitch scope={scopes[0]} selected={null} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Backlog items/ })).not.toBeInTheDocument();
  });

  it('presses the Backlog items pill when selected, and a click calls its onSelect', async () => {
    const onSelect = vi.fn();
    render(
      <MilestoneSwitch
        scope={scopes[0]}
        selected={null}
        onSelect={vi.fn()}
        items={{ count: 5, selected: true, onSelect }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Backlog items 5' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Backlog items 5' }));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('does not press All milestones while Backlog items is selected', () => {
    render(
      <MilestoneSwitch
        scope={scopes[0]}
        selected={null}
        onSelect={vi.fn()}
        items={{ count: 5, selected: true, onSelect: vi.fn() }}
      />,
    );
    expect(screen.getByRole('button', { name: 'All milestones' })).toHaveAttribute('aria-pressed', 'false');
  });
});
