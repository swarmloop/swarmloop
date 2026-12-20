import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewScopes } from '../../test/fixtures/overview-scopes';
import { ScopeCounts } from './scope-counts';

const [inshop] = overviewScopes();
const phrasesOf = (container: HTMLElement) =>
  Array.from(container.firstElementChild?.children ?? []).map((phrase) => phrase.textContent);

describe('ScopeCounts', () => {
  it('says the repositories and the tasks as two phrases, with no read-only clause', () => {
    const { container } = render(<ScopeCounts tasks={inshop.milestones[1].block.tasks} />);
    expect(phrasesOf(container)).toEqual(['4 repositories', '22 tasks, 3 of them epics with 14 subtasks']);
    expect(container).not.toHaveTextContent('read-only');
  });

  it('says every count of one in the singular', () => {
    const tasks = { ...inshop.milestones[1].block.tasks, repositories: 1, total: 1, epics: 1, subtasks: 1 };
    const { container } = render(<ScopeCounts tasks={tasks} />);
    expect(phrasesOf(container)).toEqual(['1 repository', '1 task, 1 of them an epic with 1 subtask']);
  });

  it('draws the figures bold', () => {
    render(<ScopeCounts tasks={inshop.milestones[1].block.tasks} />);
    expect(screen.getByText('14').tagName).toBe('STRONG');
  });
});
