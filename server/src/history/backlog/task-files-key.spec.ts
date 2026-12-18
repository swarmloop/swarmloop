import { SAFE_KEY } from '../../core/files/run-folder';
import { assertKey } from '../../core/errors/pipeline-result';
import { taskFilesKey } from './task-files-key';

describe('taskFilesKey', () => {
  it('is a safe folder name that is never a run key', () => {
    const key = taskFilesKey(12);

    expect(key).toMatch(/^backlog\.12\.task\./);
    expect(SAFE_KEY.test(key)).toBe(true);
    expect(() => assertKey(key)).toThrow('not a run id');
  });

  it('differs on every call', () => {
    expect(taskFilesKey(12)).not.toBe(taskFilesKey(12));
  });
});
