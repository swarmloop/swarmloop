import { basename } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { checkLabel } from '../../checks/check-names';
import { committedFiles } from '../../image/committed-file';
import type { EnvironmentConfig } from '../../image/manifest-types';
import type { CheckFailure, PreparedEnvironment } from '../types';
import { rulesThatApply } from './architecture-schema';

interface SectionInput {
  head: EnvironmentConfig;
  baseChecks: EnvironmentConfig['checks'];
  /** The proof files the head's tree has. */
  files: ReadonlySet<string>;
}

type Entry = NonNullable<EnvironmentConfig['architecture']>['rules'][string];

function proofOf(entry: Entry | undefined): string | null {
  return entry && 'proof' in entry ? entry.proof : null;
}

function checkNamesOf(entry: Entry): string[] {
  if (!('check' in entry)) return [];
  return Array.isArray(entry.check) ? entry.check : [entry.check];
}

function insideRepository(proof: string): boolean {
  return !proof.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(proof) && !proof.split(/[\\/]/).includes('..');
}

/** The reason a proof path is not a file of the repository, or null when it is one. */
function proofProblem(proof: string, files: ReadonlySet<string>): string | null {
  if (!insideRepository(proof)) {
    return `its proof "${proof}" is not inside the repository`;
  }
  return files.has(proof) ? null : `its proof "${proof}" is not a file of the repository`;
}

/** One plain sentence for each way the head's `architecture` section does not show how its rules are held. */
export function architectureProblems({ head, baseChecks, files }: SectionInput): string[] {
  const section = head.architecture;
  if (!section) {
    return baseChecks.length === 0 && head.checks.length > 0
      ? ['the project has its first checks but no `architecture` section: name the check that holds each rule']
      : [];
  }
  const shown = head.checks.map(checkLabel);
  const problems: string[] = [];
  for (const rule of rulesThatApply(section.version, section.has)) {
    const entry = section.rules[rule];
    if (!entry) {
      problems.push(`architecture rule "${rule}" applies and has no entry`);
      continue;
    }
    for (const name of checkNamesOf(entry)) {
      const matching = shown.filter((label) => label === name).length;
      if (matching === 0) {
        problems.push(`architecture rule "${rule}" names the check "${name}", which does not exist`);
      } else if (matching > 1) {
        problems.push(`architecture rule "${rule}" names the check "${name}", which is used by two checks`);
      }
    }
    const proof = proofOf(entry);
    const problem = proof === null ? null : proofProblem(proof, files);
    if (problem) {
      problems.push(`architecture rule "${rule}": ${problem}`);
    }
  }
  return problems;
}

/** The proofs the head's section lists inside the repository, each once. */
function proofsOf(head: EnvironmentConfig): string[] {
  const proofs = Object.values(head.architecture?.rules ?? {}).map(proofOf);
  return [...new Set(proofs.filter((proof): proof is string => proof !== null && insideRepository(proof)))];
}

/**
 * The failure of the checks step for the `architecture` section of the head, or null. It reads the head's own config and
 * one git listing of the proof files, and runs no project command.
 */
export async function architectureFailure(
  mount: SandboxMount,
  prepared: PreparedEnvironment,
): Promise<CheckFailure | null> {
  const { head } = prepared;
  if (!head) {
    return null;
  }
  const files = await committedFiles(mount.hostPath, proofsOf(head.config), head.tree);
  const problems = architectureProblems({
    head: head.config,
    baseChecks: prepared.record.config.checks,
    files,
  });
  if (problems.length === 0) {
    return null;
  }
  const repo = basename(mount.hostPath);
  return {
    repo,
    body: `${repo}: the architecture section is not complete:\n${problems.map((p) => `- ${p}`).join('\n')}`,
    repeated: '',
  };
}
