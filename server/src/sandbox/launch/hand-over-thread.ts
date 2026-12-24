import { lchown } from 'fs/promises';
import { parentPort, workerData } from 'worker_threads';
import { walkTree } from './hand-over-walk';

/** What the server asks of the hand-over thread. */
export interface HandOverRequest {
  path: string;
  uid: number;
}

/** What the hand-over thread tells the server. */
export type HandOverMessage = { handed: string[] } | { error: string };

const channel = parentPort;
if (!channel) throw new Error('The hand-over must be started as a worker thread');

const request = workerData as HandOverRequest;

walkTree(request.path, request.uid, lchown).then(
  (handed) => channel.postMessage({ handed } satisfies HandOverMessage),
  (error: unknown) =>
    channel.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies HandOverMessage),
);
