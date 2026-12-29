import { Injectable } from '@nestjs/common';
import { existsSync } from 'fs';
import type { GitChange } from '../../../agent-result/definitions/implementation/git-change';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { git } from '../../../git/git';
import { readGitFormat, readGitSection, type GitFormat } from '../../../git/naming/git-format';
import type { GitSection } from '../../../environment/image/manifest-types';
import {
  branchName,
  canNameBranch,
  commitMessage,
  mergeRequestTitle,
  summaryForBranch,
} from '../../../git/naming/git-names';
import { parseLearned, type LearnedRules } from '../../../git/naming/learned-rules';
import { formatBranchNames, parseBranchNames, storedBranch } from '../../../git/naming/stored-branch';
import { worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import type { RunEntity } from '../../../history/runs/run.entity';
import { root } from '../../../history/files/run-paths';
import { ARTIFACTS } from '../../contract/artifacts';
import type { Artifact } from '../../contract/artifact';
import { StepKernel } from '../../step-kernel';
import { parseRefusal } from '../git-work/git-refusal-answer';

type Run = Pick<RunEntity, 'id' | 'key' | 'parentRunId' | 'taskId' | 'title'> & {
  /** The base commit of each repository, which names are read from when a commit does not parse. */
  baseTips?: Record<string, string> | null;
};
type StoredResult = Pick<Artifact<unknown>, 'kind' | 'parse'>;

/** What a stored implement or plan result may say of the change: its own, and a split plan's per task. */
interface ChangeResult {
  change?: GitChange;
  tasks?: { id: string; change?: GitChange }[];
}

/** The words of a name: the change that gives them, and the summary of that same change. */
interface Words {
  requirements: string;
  change: GitChange | undefined;
  summary: string;
}

/** What the names of a run are made of: the subject of its change, which is in English, else the ticket, the title or the prompt. */
function summaryOf(requirements: string, run: Run, change: GitChange | undefined): string {
  return change?.subject.trim() || summaryForBranch(requirements, run.key, run.title);
}

/** On a pushed branch, a commit that implement named no change for is a fix of the plan's change, or of the summary. */
function followUp({ change, summary, implemented }: Words & { implemented: boolean }): GitChange | undefined {
  return implemented ? change : { ...(change ?? { subject: summary }), type: 'fix' as const };
}

/** The one place that knows which name a run's branch, commits and merge request carry. */
@Injectable()
export class RunNames {
  constructor(private readonly kernel: StepKernel) {}

  /**
   * The stored branch of a repository, or today's name for a run that stored none. Null reads the run's first line.
   * `names` is the branch names document when the caller has read it already; it is read here otherwise.
   */
  async branch(run: Run, repo: string | null, names?: string | null): Promise<string> {
    const stored =
      names === undefined ? await this.kernel.documents.latestBody(run.key, ARTIFACTS.branchNames.kind) : names;
    const requirements = await this.kernel.documents.latestBody(run.key, ARTIFACTS.requirements.kind);
    if (!requirements && parseBranchNames(stored).size === 0) {
      throw new SwarmloopError('requirements is missing');
    }
    // No title here: this is the name a run made before names were stored, which its branch still carries.
    return storedBranch(stored, repo, run.key, requirements ? summaryForBranch(requirements, run.key) : '');
  }

  /** The git rules the run learned, read once per naming call. */
  async learnedRules(run: Run): Promise<LearnedRules[]> {
    return (await this.kernel.documents.bodiesOfKind(run.id, ARTIFACTS.learnedGitRules.kind)).map(parseLearned);
  }

  /**
   * Stores the branch of each repository that has none, and returns every line. A repository keeps the name it has;
   * a worktree already on today's name keeps it; each repository gets the name of its own format, except in a run that
   * splits: its subtasks name one base branch, so every repository shares the name of the first repository's format.
   * `learned` gives the run's learned rules, read only when a name is missing; a caller that reads them already passes its read.
   * `names` is the branch names document when the caller has read it already, so it is not read twice.
   */
  async store(
    run: RunEntity,
    repos: string[],
    split = false,
    learned: () => Promise<LearnedRules[]> = () => this.learnedRules(run),
    names?: string | null,
  ): Promise<Map<string, string>> {
    const stored =
      names === undefined ? await this.kernel.documents.latestBody(run.key, ARTIFACTS.branchNames.kind) : names;
    const lines = parseBranchNames(stored);
    const missing = repos.filter((repo) => !lines.has(repo));
    if (missing.length === 0) {
      return lines;
    }
    const { requirements, change, summary } = await this.lastChange(run);
    const before = summaryForBranch(requirements, run.key);
    const rules = await learned();
    let shared = split ? ([...lines.values()][0] ?? null) : null;
    for (const repo of missing) {
      const name = shared ?? (await this.fresh(run, repo, { summary, before, change, learned: rules }));
      shared = split ? name : null;
      lines.set(repo, name);
    }
    await this.kernel.documents.putDocument(run, ARTIFACTS.branchNames.kind, formatBranchNames(lines));
    return lines;
  }

  /** The stored branch of each repository, read once, for the steps that work on every tree of the run. */
  async branchOf(run: Run, repos: string[]): Promise<(repo: string) => string> {
    const names = new Map<string, string>();
    for (const repo of repos) {
      names.set(repo, await this.branch(run, repo));
    }
    return (repo) => names.get(repo) ?? '';
  }

  /**
   * The commit message of a repository. Its first commit and any commit before a push are named by the run as a whole;
   * a commit after the push answers a return, so implement's last change names it.
   */
  async commitMessage(run: Run, repo: string, learned?: LearnedRules[]): Promise<string> {
    const rules = learned ?? (await this.learnedRules(run));
    if (!(await this.pushed(run))) {
      const { change, summary } = await this.wholeRun(run);
      return this.render(run, repo, { change, summary, learned: rules });
    }
    const words = await this.lastChange(run);
    return this.render(run, repo, { change: followUp(words), summary: words.summary, learned: rules });
  }

  /**
   * The commit of the run's work that a rebase makes, in each repository's format. The run as a whole names it, also
   * after the push; only a run with no change anywhere is a fix once pushed.
   */
  async squashMessageOf(run: Run, repos: string[]): Promise<(repo: string) => string> {
    const pushed = await this.pushed(run);
    const { change, summary } = await this.wholeRun(run);
    const named = change ?? (pushed ? { type: 'fix' as const, subject: summary } : undefined);
    return this.messagesOf(run, repos, named, summary);
  }

  /**
   * The commit of each repository's own edits, in each repository's format, as implement named them: a commit after the
   * push that implement named no type for is a fix.
   */
  async partMessageOf(run: Run, repos: string[]): Promise<(repo: string) => string> {
    const pushed = await this.pushed(run);
    const words = await this.lastChange(run);
    return this.messagesOf(run, repos, pushed ? followUp(words) : words.change, words.summary);
  }

  /**
   * Makes `name` the stored branch of the repository, and of every repository that shared its old name, read-only ones
   * included: a stored line is not a git write, and the run reads its first line as the branch of the whole split run.
   */
  async rename(run: RunEntity, repo: string, name: string): Promise<void> {
    const lines = parseBranchNames(await this.kernel.documents.latestBody(run.key, ARTIFACTS.branchNames.kind));
    const old = lines.get(repo);
    for (const [other, branch] of lines) {
      if (other === repo || branch === old) {
        lines.set(other, name);
      }
    }
    await this.kernel.documents.putDocument(run, ARTIFACTS.branchNames.kind, formatBranchNames(lines));
  }

  /** The repositories that carry the same stored branch as `repo`, itself included. */
  async sharing(run: Run, repo: string): Promise<string[]> {
    const lines = parseBranchNames(await this.kernel.documents.latestBody(run.key, ARTIFACTS.branchNames.kind));
    const name = lines.get(repo);
    return [...lines]
      .filter(([other, branch]) => other === repo || (name !== undefined && branch === name))
      .map(([other]) => other);
  }

  /** Every distinct branch of the run, for what looks a request up without knowing its repository. */
  async allBranches(run: Run): Promise<string[]> {
    const lines = parseBranchNames(await this.kernel.documents.latestBody(run.key, ARTIFACTS.branchNames.kind));
    return lines.size === 0 ? [await this.branch(run, null)] : [...new Set(lines.values())];
  }

  /**
   * The branch the repository's current format gives for the run's latest change, which may differ from the stored one.
   * `learned` are the run's learned rules when the caller has read them already.
   */
  async renderedBranch(run: Run, repo: string, learned?: LearnedRules[]): Promise<string> {
    const { change, summary } = await this.lastChange(run);
    const template = (await this.gitSection(run, repo, learned ?? (await this.learnedRules(run))))?.branch ?? null;
    return branchName(run.key, summary, { template, change });
  }

  /** The title of a repository's merge request, named by the run as a whole. */
  async title(run: Run, repo: string, learned?: LearnedRules[]): Promise<string> {
    const rules = learned ?? (await this.learnedRules(run));
    const { change, summary } = await this.wholeRun(run);
    const template = (await this.format(run, repo, rules)).title;
    return mergeRequestTitle(run.key, summary, { template, change });
  }

  /**
   * The title of a task that merges into the feature branch, or null when the repository has no title format. `learned` are
   * the run's learned rules when the caller has read them already.
   */
  async taskTitle(run: Run, repo: string, task: string, learned?: LearnedRules[]): Promise<string | null> {
    const template = (await this.format(run, repo, learned ?? (await this.learnedRules(run)))).title;
    if (template === null) {
      return null;
    }
    const { change, summary } = await this.wholeRun(run);
    return mergeRequestTitle(run.key, summary, { template, task, change });
  }

  /** The branch merge requests aim at, when the repository names one. */
  async target(run: Run, repo: string, learned?: LearnedRules[]): Promise<string | null> {
    return (await this.gitSection(run, repo, learned ?? (await this.learnedRules(run))))?.target ?? null;
  }

  /** The `git` section in force for the repository: the names that need no tool file read from it. */
  private gitSection(run: Run, repo: string, learned: LearnedRules[]): Promise<GitSection | null> {
    return readGitSection(
      worktreePath(root(this.kernel.config), run.key, repo),
      run.baseTips?.[repo] ?? null,
      learned,
      repo,
    );
  }

  private format(run: Run, repo: string, learned: LearnedRules[]): Promise<GitFormat> {
    return readGitFormat(
      worktreePath(root(this.kernel.config), run.key, repo),
      run.baseTips?.[repo] ?? null,
      learned,
      repo,
    );
  }

  private async render(
    run: Run,
    repo: string,
    words: { change: GitChange | undefined; summary: string; learned: LearnedRules[] },
  ): Promise<string> {
    const template = (await this.format(run, repo, words.learned)).commit;
    return commitMessage(run.key, words.summary, { template, change: words.change });
  }

  /** Each repository's message, rendered from its own format; one change and one summary serve every repository. */
  private async messagesOf(
    run: Run,
    repos: string[],
    change: GitChange | undefined,
    summary: string,
  ): Promise<(repo: string) => string> {
    const learned = await this.learnedRules(run);
    const messages = new Map<string, string>();
    for (const repo of repos) {
      messages.set(repo, await this.render(run, repo, { change, summary, learned }));
    }
    return (repo) => messages.get(repo) ?? '';
  }

  /** Whether the run's branch has been pushed, which a pipeline ref stored by the push shows. */
  private async pushed(run: Run): Promise<boolean> {
    return (await this.kernel.documents.latestBody(run.key, ARTIFACTS.pipelineRef.kind)) !== null;
  }

  private async requirements(run: Run): Promise<string> {
    const requirements = await this.kernel.documents.latestBody(run.key, ARTIFACTS.requirements.kind);
    if (!requirements) {
      throw new SwarmloopError('requirements is missing');
    }
    return requirements;
  }

  /** The words a name made of `change` has: the summary of that same change. */
  private async wordsOf(run: Run, change: GitChange | undefined): Promise<Words> {
    const requirements = await this.requirements(run);
    return { requirements, change, summary: summaryOf(requirements, run, change) };
  }

  /**
   * The words of the run as a whole, which name the request's title, the first commit, a rebase and a part's merge title:
   * the refused name's answer, else the newest plan's change, else the change the parent's plan gave this part, else
   * implement's newest change.
   */
  private async wholeRun(run: Run): Promise<Words> {
    const change =
      (await this.answered(run)) ??
      (await this.planOf(run.key))?.change ??
      (await this.taskChange(run)) ??
      (await this.implementOf(run.key))?.change;
    return this.wordsOf(run, change);
  }

  /**
   * The words of the run's last change, which name a commit after a push, an epic's own edits and branch names: the
   * refused name's answer, else implement's newest change, else the plan's, else the change the parent's plan gave this
   * part. `implemented` is true when the answer or implement gave the change.
   */
  private async lastChange(run: Run): Promise<Words & { implemented: boolean }> {
    const own = (await this.answered(run)) ?? (await this.implementOf(run.key))?.change;
    const change = own ?? (await this.planOf(run.key))?.change ?? (await this.taskChange(run));
    return { ...(await this.wordsOf(run, change)), implemented: own !== undefined };
  }

  /** The change of the host's answer to a refused name, when the host refused one. */
  private async answered(run: Run): Promise<GitChange | undefined> {
    const refusal = await this.kernel.documents.latestBody(run.key, ARTIFACTS.gitRefusal.kind);
    return parseRefusal(refusal ?? '')?.answer.change;
  }

  private planOf(key: string): Promise<ChangeResult | null> {
    return this.latestResult(key, [ARTIFACTS.planResult, ARTIFACTS.planImproveResult]);
  }

  private implementOf(key: string): Promise<ChangeResult | null> {
    return this.latestResult(key, [ARTIFACTS.implementationResult, ARTIFACTS.implementationImproveResult]);
  }

  private async taskChange(run: Run): Promise<GitChange | undefined> {
    const parent = run.parentRunId === null ? null : await this.kernel.runs.findById(run.parentRunId);
    if (!parent) {
      return undefined;
    }
    const plan = await this.planOf(parent.key);
    return plan?.tasks?.find((task) => task.id === run.taskId)?.change;
  }

  /**
   * `before` is the summary a run had before titles named it: a worktree already on its name keeps it. `learned` are the
   * run's learned git rules, read once by the caller.
   */
  private async fresh(
    run: Run,
    repo: string,
    words: { summary: string; before: string; change: GitChange | undefined; learned: LearnedRules[] },
  ): Promise<string> {
    const tree = worktreePath(root(this.kernel.config), run.key, repo);
    if (canNameBranch(words.before) && existsSync(tree)) {
      const earlier = branchName(run.key, words.before);
      if ((await withWorktree(tree, () => git(['-C', tree, 'branch', '--show-current']))) === earlier) {
        return earlier;
      }
    }
    const template = (await this.gitSection(run, repo, words.learned))?.branch ?? null;
    return branchName(run.key, words.summary, { template, change: words.change });
  }

  /** The newest stored result among the kinds, or null. A result that no longer reads is none. */
  private async latestResult(key: string, kinds: StoredResult[]): Promise<ChangeResult | null> {
    let newest: { id: number; body: string; kind: StoredResult } | null = null;
    for (const kind of kinds) {
      const found = await this.kernel.documents.latestDocument(key, kind.kind);
      if (found && (!newest || found.id > newest.id)) {
        newest = { ...found, kind };
      }
    }
    try {
      return newest ? (newest.kind.parse(newest.body) as ChangeResult) : null;
    } catch {
      return null;
    }
  }
}
