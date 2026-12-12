import { readFile } from 'fs/promises';

/** The text of a file, read without blocking the main thread; null when the file does not exist. Any other error is thrown. */
export async function readIfPresent(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}
