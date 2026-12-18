import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { BacklogSwitch } from './backlog-switch';
import { MilestoneSwitch } from './milestone-switch';

const scopes = overviewScopes();
const pills = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('BacklogSwitch', () => {
  it('has one pill per backlog with its percent, and All backlogs, the selected one pressed', () => {
    render(<BacklogSwitch scopes={scopes} selected={scopes[0]} onSelect={vi.fn()} />);
    expect(pills()).toEqual(['inshop-crm-legacy-rewrite 45%', 'swarmloop 85%', 'All backlogs']);
    expect(screen.getByRole('button', { name: 'inshop-crm-legacy-rewrite 45%' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('a click calls the setter with the backlog name', async () => {
    const onSelect = vi.fn();
    render(<BacklogSwitch scopes={scopes} selected={scopes[0]} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: 'swarmloop 85%' }));
    expect(onSelect).toHaveBeenCalledWith('swarmloop');
  });

  it('a click on All backlogs calls the setter with all', async () => {
    const onSelect = vi.fn();
    render(<BacklogSwitch scopes={scopes} selected={scopes[0]} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: 'All backlogs' }));
    expect(onSelect).toHaveBeenCalledWith('all');
  });

  it('draws its children after All backlogs', () => {
    render(
      <BacklogSwitch scopes={scopes} selected={null} onSelect={vi.fn()}>
        <button>+ New backlog</button>
      </BacklogSwitch>,
    );
    expect(pills().slice(-2)).toEqual(['All backlogs', '+ New backlog']);
  });

  it('draws the name and the percent as separate parts', () => {
    render(<BacklogSwitch scopes={scopes} selected={scopes[0]} onSelect={vi.fn()} />);
    const pill = screen.getByRole('button', { name: 'inshop-crm-legacy-rewrite 45%' });
    expect(within(pill).getByText('45%')).toBeInTheDocument();
    expect(within(pill).getByText('inshop-crm-legacy-rewrite')).toBeInTheDocument();
  });

  it('shows no percent for a backlog with no active milestone', () => {
    render(<BacklogSwitch scopes={[{ ...scopes[0], activePercent: null }]} selected={null} onSelect={vi.fn()} />);
    expect(pills()).toEqual(['inshop-crm-legacy-rewrite']);
  });
});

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
});
