import { lchown } from 'fs/promises';
import { parentPort, workerData } from 'worker_threads';
import { walkTree } from './hand-over-walk';

/** What the server asks of the hand-over thread. */
export interface HandOverRequest {
  path: string;
  uid: number;
}

/** What the hand-over thread tells the server: how many entries it handed over, not their paths, so the main loop reads one number. */
export type HandOverMessage = { handed: number } | { error: string };

const channel = parentPort;
if (!channel) throw new Error('The hand-over must be started as a worker thread');

const request = workerData as HandOverRequest;

walkTree(request.path, request.uid, lchown).then(
  (handed) => channel.postMessage({ handed: handed.length } satisfies HandOverMessage),
  (error: unknown) =>
    channel.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies HandOverMessage),
);
