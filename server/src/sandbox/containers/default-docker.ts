import { execFile } from 'child_process';
import { haltReason } from '../../core/errors/halted-runs';

/** Runs one docker command. With a signal, an abort ends the call and rejects with the signal's reason. */
export function defaultDocker(args: string[], timeoutMs = 30_000, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // BuildKit writes its whole log to the output, and the default buffer of 1 MB would fail a long build.
    const options = { encoding: 'utf8' as const, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, signal };
    execFile('docker', args, options, (error, stdout) => {
      if (error) {
        reject(signal?.aborted ? haltReason(signal) : new Error(error.message, { cause: error }));
        return;
      }
      resolve(stdout);
    });
  });
}
