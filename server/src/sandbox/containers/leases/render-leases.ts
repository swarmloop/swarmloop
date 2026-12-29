import { randomBytes } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import {
  copyFontFiles,
  removeFontFiles,
  removePolicyFile,
  writePolicyFile,
  type LeaseFiles,
  type LeaseFont,
} from './lease-files';
import { PortPool } from './port-pool';

/** A lease of one render call: the proxy address that names it, and the release that returns the proxy's log of it. */
interface RenderLease {
  /** The proxy URL the renderer's browser context uses; the port is the lease. */
  proxy: string;
  /** Removes the lease, frees its port and returns the proxy's log of its requests, one line each. */
  release: () => string;
}

/**
 * The leases of the renderer, keyed by a port of the egress proxy: `port-<n>.json` holds the hosts and the run, and the
 * proxy writes `port-<n>.log` beside it. The render's font files are copied beside it as `port-<n>.font-<i>` and named
 * in the policy, so the proxy answers a request for one from the lease's own copy. No render outlives the server that opened it, so a start removes what is left.
 * A request can end after its lease did and the next lease of the port reuses the file name, so each lease has an id
 * that the proxy writes into every log line, and a release returns only the lines of its own lease.
 */
export class RenderLeases {
  private readonly pool: PortPool;

  constructor(private readonly options: { dir: string; address: string; ports: number[] }) {
    this.pool = new PortPool(options.ports);
    this.removeAll();
  }

  /** The lowest free port with its policy written before the browser's first request. Waits while every port is held. */
  async lease(
    files: LeaseFiles,
    policy: { hosts: string[]; run: string; fonts?: string[] },
    now: number,
    ttlMs: number,
    signal?: AbortSignal,
  ): Promise<RenderLease> {
    const port = await this.pool.take(signal);
    const file = join(this.options.dir, `port-${port}.json`);
    const log = join(this.options.dir, `port-${port}.log`);
    const id = randomBytes(9).toString('base64url');
    const { fonts = [], ...rest } = policy;
    let copies: LeaseFont[] = [];
    try {
      copies = copyFontFiles(files, `port-${port}`, fonts);
      const lease = { ...rest, ...(copies.length > 0 ? { fonts: copies } : {}), id, issued: now, expires: now + ttlMs };
      if (!writePolicyFile(file, `${JSON.stringify(lease)}\n`, files.reader, files.own)) {
        throw new SwarmloopError('the egress lease already exists');
      }
    } catch (error) {
      removeFontFiles(files.dir, copies);
      removePolicyFile(file);
      this.pool.free(port);
      throw error;
    }
    let released = false;
    return {
      proxy: `http://${this.options.address}:${port}`,
      release: () => {
        if (released) {
          return '';
        }
        released = true;
        let text = '';
        try {
          text = readFileSync(log, 'utf8');
        } catch {
          // The proxy wrote no request of this lease.
        }
        removePolicyFile(file);
        removePolicyFile(log);
        removeFontFiles(files.dir, copies);
        this.pool.free(port);
        return ownLines(text, id);
      },
    };
  }

  private removeAll(): void {
    let names: string[];
    try {
      names = readdirSync(this.options.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (/^port-\d+\.(json|log|font-\d+)$/.test(name)) {
        removePolicyFile(join(this.options.dir, name));
      }
    }
  }
}

/** The lines of the proxy's log that belong to one lease, without the lease's id. */
function ownLines(text: string, id: string): string {
  const own: string[] = [];
  for (const line of text.split('\n')) {
    try {
      const { leaseId, ...rest } = JSON.parse(line) as { leaseId?: string };
      if (leaseId === id) {
        own.push(`${JSON.stringify(rest)}\n`);
      }
    } catch {
      continue;
    }
  }
  return own.join('');
}
