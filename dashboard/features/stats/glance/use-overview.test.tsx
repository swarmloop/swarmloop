import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOverview } from '../../../lib/endpoints/endpoints';
import { overviewView } from '../../../test/fixtures/overview-fixtures';
import { useOverview } from '..';
import { PartsWrapper } from './test-wrapper.spec-helpers';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getOverview: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

beforeEach(() => vi.mocked(getOverview).mockReset());

describe('useOverview', () => {
  it('reads the Overview of the range it is given', async () => {
    vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
    const { result } = renderHook(() => useOverview('all'), { wrapper: PartsWrapper });
    await waitFor(() => expect(result.current?.range).toBe('all'));
    expect(getOverview).toHaveBeenCalledWith('all', expect.any(Number));
  });
});
