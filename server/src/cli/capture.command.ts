import { Command, CommandRunner } from 'nest-commander';
import { RepositoryCapture } from '../pipeline/repository-capture';

@Command({
  name: 'capture',
  arguments: '<path> [pages...]',
  description: "Capture the screen pages a repository's .swarmloop.json names; exits 1 when a capture fails",
})
export class CaptureCommand extends CommandRunner {
  constructor(private readonly captures: RepositoryCapture) {
    super();
  }

  async run(passed: string[]): Promise<void> {
    const [path = '', ...pages] = passed;
    const result = await this.captures.capturePages(path, pages);
    if (!result.ok) {
      process.stderr.write(`${result.log}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${result.log}\n`);
    for (const image of result.images) {
      process.stdout.write(`${image.path}\n`);
    }
  }
}
