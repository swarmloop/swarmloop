import type { EnvironmentRecord } from './types';
import { checkRun } from './config';

/** The text of a run's environment for an agent. `servicesRun` is false for a launch that starts none of the project's services. */
export function environmentNote(record: EnvironmentRecord, servicesRun = true): string {
  const { config } = record;
  const extra = config.network === 'setup' ? [] : (config.hosts?.agent ?? []);
  const services = Object.keys(config.services?.use ?? {});
  const closing =
    services.length > 0
      ? 'There is no Docker, and no other network.'
      : 'There is no Docker, no database or other service, and no other network.';
  const lines = [
    `# Project environment`,
    'These are the execution capabilities of the current implementation stage, including resumed sessions.',
    `This container runs in ${record.image ?? config.image ?? 'the project image'} from ${config.source} of ${record.repo}, with the project's own toolchain.`,
    ...versionLines(services, servicesRun),
    config.network === 'setup'
      ? `The project's toolchain is ready: the setup installed the dependencies; package registries are not reachable, so you cannot add or update a dependency. When the task needs a new one, say so in the summary. ${closing}`
      : `The project's toolchain and its package manager are ready. Package registries are reachable${extra.length > 0 ? `, and so are these hosts: ${extra.join(', ')}` : ''}, so you can add or update a dependency; the lockfile it writes is committed with your work. ${closing}`,
  ];
  if (config.checks.length > 0) {
    lines.push(
      'The checks step runs these right after your turn, so leave them to it, except a check that came back red:',
      ...config.checks.map((check) => `- \`${checkRun(check)}\``),
    );
  } else {
    lines.push(
      'The repository names no checks, so the checks step runs none; CI on the pushed branch is the first full check.',
    );
  }
  if (config.setup && config.network !== 'setup') {
    lines.push(`If a dependency or a generated file is missing, run the setup again: \`${config.setup}\`.`);
  }
  lines.push(
    'CI configuration may be changed when required by the task. Describe changes to workflow triggers, permissions, secret access, and runners in the summary.',
  );
  const setup = record.setup;
  if (setup && setup.exitCode !== 0) {
    lines.push(
      config.network === 'setup'
        ? `The setup \`${setup.command}\` failed with exit ${setup.exitCode}. Fix the cause when it is in the repository, and say in the summary what could not be installed. Its last lines:`
        : `The setup \`${setup.command}\` failed with exit ${setup.exitCode}. Fix the cause when it is in the repository, or install what is missing yourself. Its last lines:`,
      '```',
      setup.tail.trimEnd(),
      '```',
    );
  }
  lines.push('In the summary, name the tests you ran and their result.');
  lines.push(
    'The server runs every declared check after the implement-improve pass, before code review; a failed check stops the run there.',
  );
  return lines.join('\n');
}

/** Which version each part of the environment is: the base's, the last commit's, or the tree as it is. */
function versionLines(services: string[], servicesRun: boolean): string[] {
  const lines = [
    "The image, setup, check commands, network and caches are those of the run's base, not of your edits.",
    'The checks step takes the image, the Dockerfile, the services and `screens` from the tree as it is, with your uncommitted edits, and the check commands and the rest from the base.',
    'A render you ask for reads `screens` from the tree at the moment you ask.',
  ];
  if (services.length > 0 && servicesRun) {
    lines.push(
      `These services run beside you with the base's settings and the files at the last commit: ${services.join(', ')}. Your own edits of them are first tried by the checks.`,
    );
  } else if (services.length > 0) {
    lines.push(
      `The project's services (${services.join(', ')}) are not started for this launch, so they are not running beside you.`,
    );
  }
  return lines;
}

/** What an implement agent is told of its container when the repository has no project image to run it in. */
export function agentImageNote(): string {
  return [
    '# Project environment',
    "This container is the agent image, with no project environment: the project's toolchain is not installed here, and the checks step is the first full check.",
  ].join('\n');
}

/** Append the current environment policy without rewriting task requirements or saved checklists. */
export function withEnvironment(prompt: string, note: string): string {
  return `${prompt.trimEnd()}\n\n${note}\n`;
}
