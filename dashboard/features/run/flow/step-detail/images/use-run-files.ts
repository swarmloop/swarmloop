import { useEffect, useState } from 'react';
import type { RunFilesView } from '@contract/documents/run-files';
import { getRunFiles } from '../../../../../lib/endpoints/endpoints';

/** The files of a run, read again when its revision changes. Nothing while they load or when they cannot be read. */
export function useRunFiles(runKey: string, revision: string): RunFilesView | null {
  const [files, setFiles] = useState<RunFilesView | null>(null);
  useEffect(() => {
    let current = true;
    getRunFiles(runKey)
      .then((view) => current && setFiles(view))
      .catch(() => current && setFiles(null));
    return () => {
      current = false;
    };
  }, [runKey, revision]);
  return files;
}
