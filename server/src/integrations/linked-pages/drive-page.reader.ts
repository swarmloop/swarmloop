import type { IssuePage } from '../issue-tracker/issue-bundle';
import { request } from '../http';
import { FetchFailed, isHostOutage } from '../../core/errors/swarmloop-error';
import { driveTarget, loadDrive } from './drive';
import type { PageReadContext, PageReader } from './page-reader';

export class DrivePageReader implements PageReader {
  accepts(url: string): boolean {
    return driveTarget(url) !== null;
  }

  async read(url: string, context: PageReadContext): Promise<IssuePage> {
    let status: number | null = null;
    try {
      const loaded = await loadDrive(url, async (exportUrl) => {
        const response = await request(context.clock, exportUrl, { Accept: '*/*' });
        status = response.status;
        return response;
      });
      return {
        source: 'drive',
        id: loaded.id,
        title: loaded.title,
        path: '',
        url,
        body: loaded.body,
        encoding: loaded.encoding,
      };
    } catch (error) {
      if (error instanceof FetchFailed || isHostOutage(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : `drive is not readable: ${url}`;
      throw new FetchFailed(message, status);
    }
  }
}
