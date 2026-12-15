import type { TestApp } from './test-app';

/** Reads the app's real routes as a signed-in person and counts the characters of every body it reads. */
export class RouteReads {
  /** The characters of the bodies read so far. */
  bytes = 0;

  constructor(private readonly app: TestApp) {}

  async json<T>(path: string): Promise<T> {
    const response = await fetch(`${this.app.url}${path}`, { headers: this.app.auth });
    const text = await response.text();
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}: ${text}`);
    this.bytes += Buffer.byteLength(text);
    return JSON.parse(text) as T;
  }
}
