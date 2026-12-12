import { parentPort, workerData } from 'worker_threads';
import { RelayListener, type CdpRelayRequest } from './listener';

/** What the relay's thread tells the server. */
export type ThreadMessage =
  | { kind: 'listening'; port: number }
  | { kind: 'failed'; message: string }
  | { kind: 'warn'; text: string }
  | { kind: 'closed' };

/** What the server tells the relay's thread. */
export interface ThreadCommand {
  kind: 'close';
}

const channel = parentPort;
if (!channel) throw new Error('The relay thread must be started as a worker thread');

function tell(message: ThreadMessage): void {
  channel?.postMessage(message);
}

const listener = new RelayListener(workerData as CdpRelayRequest, (text) => tell({ kind: 'warn', text }));

listener.listen().then(
  (port) => tell({ kind: 'listening', port }),
  (error: unknown) => tell({ kind: 'failed', message: error instanceof Error ? error.message : String(error) }),
);

channel.on('message', (command: ThreadCommand) => {
  if (command.kind !== 'close') return;
  const closed = (): void => tell({ kind: 'closed' });
  listener.close().then(closed, closed);
});
