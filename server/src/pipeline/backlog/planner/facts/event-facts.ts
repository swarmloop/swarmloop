import { briefFolderPath, MAIN_FAILED_JOB_FILE } from '../../../../core/files/brief-folders';
import { Injectable } from '@nestjs/common';
import { AttachmentStore } from '../../../../history/files/attachment-store';
import { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import type { BacklogEventRecord, Facts } from '../../../../history/backlog/writers';
import { FlakyTestRepository } from '../../../../history/stats/flaky-test.repository';
import { DocumentRepository } from '../../../../history/documents/document.repository';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { MergeMarks } from '../../../../steps/shared/publishing/merge-marks';
import type { QuestionParts } from '../../../../contract/api';
import { readStoredQuestions } from '../../../../steps/shared/questions/question-parts';
import { redact } from '../../../../config/env/redact';
import { wholeJobTrace } from '../../../../steps/pipeline/report/job-trace';
import { RepositoryHost } from '../../../../steps/shared/git-work/repository-host';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../../contract/states/environment-build';
import { RunFacts, type LabelledText } from './run-facts';

/** The lines of a failing job's log that the planner reads, the last ones. */
const LOG_LINES = 60;
/** The lines of a merged run's commit note that the planner reads. */
const NOTE_LINES = 40;

/** The text, or its last `keep` lines after a note that says how many lines are left out and where the whole text is. */
function tail(text: string, keep: number, whole: string): string {
  const lines = text.trimEnd().split('\n');
  if (lines.length <= keep) return lines.join('\n');
  return [`${lines.length - keep} earlier lines are left out; the whole text is ${whole}.`, ...lines.slice(-keep)].join(
    '\n',
  );
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'the read failed';
}

/** Who approves what a question shows and where its images are, in the words the planner reads; nothing for a question that has no approver. */
function approvalFacts(parts: QuestionParts[]): Facts {
  const approvers = parts.flatMap((item) => (item.approval ? [item.approval] : []));
  if (approvers.length === 0) return {};
  const images = parts.flatMap((item) => (item.attachments ?? []).map((file) => file.path ?? file.name));
  return { approval: approvers.join(', '), ...(images.length > 0 ? { images: images.join('\n') } : {}) };
}

/** Each note of each reviewer's stored result as `<reviewer>: <note>` on one line, in the order the reviewers are given; a note's line breaks become spaces. */
function reviewNoteLines(reviews: Record<string, { notes?: string[] } | undefined>): string[] {
  return Object.entries(reviews).flatMap(([reviewer, result]) =>
    (result?.notes ?? []).map((note) => `${reviewer}: ${note.replaceAll('\n', ' ')}`),
  );
}

/** The folder the turn's agent reads the whole texts in, read only. */
const TURN_FILES = briefFolderPath('attachments');

/** Gives each event of a turn the facts the planner needs to act on it, in plain words. It reads, and writes only the whole texts into the turn's folder. */
@Injectable()
export class EventFacts {
  private readonly marks: MergeMarks;

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly documents: DocumentRepository,
    private readonly host: RepositoryHost,
    private readonly runFacts: RunFacts,
    private readonly files: AttachmentStore,
    private readonly flaky: FlakyTestRepository,
  ) {
    this.marks = new MergeMarks(documents);
  }

  /** The event's own facts and, for the kinds that have them, the facts read from the run's documents or the code host. */
  async of(owner: string, event: BacklogEventRecord, turnKey: string): Promise<Facts> {
    try {
      if (event.kind === 'run-needs-person') {
        const run = event.facts.endRun ?? event.facts.runKey;
        const asked = await this.question(event.facts.runKey);
        return { ...event.facts, ...asked, ...(await this.run(turnKey, run, event.facts.runKey)) };
      }
      if (event.kind === 'run-asks-planner') {
        const asked = await this.question(event.facts.runKey, event.facts.questionId);
        return { ...event.facts, ...asked, ...(await this.run(turnKey, event.facts.runKey, event.facts.runKey)) };
      }
      if (event.kind === 'command-refused') {
        return { ...event.facts, ...(await this.run(turnKey, event.facts.run, event.facts.run)) };
      }
      if (event.kind === 'task-merged') return { ...event.facts, ...(await this.merged(event)) };
      if (event.kind === 'main-red')
        return { ...event.facts, ...(await this.failedJob(owner, event.facts.repository, turnKey)) };
      if (event.kind === 'environment-broken') {
        return { ...event.facts, ...(await this.buildOutput(turnKey, event.facts.runKey)) };
      }
      if (event.kind === 'flaky-check') return { ...event.facts, ...(await this.flakyLogs(turnKey, event.facts)) };
      return event.facts;
    } catch (error) {
      return { ...event.facts, note: `its facts could not be read: ${reasonOf(error)}` };
    }
  }

  /** What is decided and each side of every question the run waits on, or of the one question named, in the shape the run page shows. */
  private async question(runKey: string | undefined, questionId?: string): Promise<Facts> {
    if (!runKey) return {};
    const parts = readStoredQuestions((await this.documents.latestBody(runKey, 'question_parts')) ?? '');
    const stored = questionId === undefined ? parts : parts.filter((item) => item.question === questionId);
    if (questionId !== undefined && stored.length === 0) return {};
    if (stored.length > 0) {
      return {
        question: stored.map(({ parts }) => parts.decide).join('\n'),
        sides: stored
          .flatMap(({ parts }) => parts.sides.map((side) => `${side.who}: ${side.text.replaceAll('\n', ' ')}`))
          .join('\n'),
        ...approvalFacts(stored.map(({ parts }) => parts)),
      };
    }
    const asked = (await this.documents.latestBody(runKey, 'questions'))?.trim();
    return asked ? { question: asked } : { note: 'the run has no stored question' };
  }

  /** The run's failed step, its error, its failed check commands and its failed CI jobs, each cut by `tail` with its whole text in the turn's folder. `part` names the run when it is not the event's own. */
  private async run(turnKey: string, runKey: string | undefined, own: string | undefined): Promise<Facts> {
    const texts = runKey ? await this.runFacts.of(runKey) : null;
    if (!runKey || !texts) return {};
    const facts: Facts = { step: texts.step };
    if (runKey !== own) facts.part = runKey;
    if (texts.error) facts.error = await this.cut(turnKey, `${runKey}-error.txt`, texts.error);
    for (const [kind, found] of [
      ['checks', texts.checks],
      ['ci', texts.ci],
    ] as const) {
      const cut = await Promise.all(
        found.map((item, index) => this.cutLabelled(turnKey, runKey, kind, item, index, found.length)),
      );
      if (cut.length > 0) facts[kind] = cut.join('\n\n');
    }
    return facts;
  }

  private async cutLabelled(
    turnKey: string,
    runKey: string,
    kind: string,
    item: LabelledText,
    index: number,
    count: number,
  ) {
    const file = `${runKey}-${kind}${count > 1 ? `-${index + 1}` : ''}.txt`;
    return `${item.label}\n${await this.cut(turnKey, file, item.text)}`;
  }

  /** The text cut to its last lines, and the whole text written into the turn's folder under `file`. */
  private async cut(turnKey: string, file: string, text: string): Promise<string> {
    await this.files.write(turnKey, file, text);
    return tail(text, LOG_LINES, `in ${TURN_FILES}/${file}`);
  }

  private async merged(event: BacklogEventRecord): Promise<Facts> {
    const slug = event.facts.slug;
    const task = (await this.backlogs.tasks(event.backlogId)).find((record) => record.slug === slug);
    const runKey = task?.runKey;
    if (!runKey) return { note: 'the task has no run' };
    const facts: Facts = {};
    const report = (await this.documents.latestBody(runKey, ARTIFACTS.reviewReport.kind))?.trim();
    if (report) facts.report = report;
    const reviews = {
      code: await this.reviewResult(runKey, ARTIFACTS.reviewCodeResult),
      behavior: await this.reviewResult(runKey, ARTIFACTS.reviewBehaviorResult),
      requirements: await this.reviewResult(runKey, ARTIFACTS.reviewRequirementsResult),
    };
    const statuses = reviews.requirements?.requirements;
    if (statuses && statuses.length > 0) {
      facts.requirements = statuses.map((mark) => `${mark.id} is ${mark.status}: ${mark.note}`).join('\n');
    }
    const notes = reviewNoteLines(reviews);
    if (notes.length > 0) facts.notes = notes.join('\n');
    const marks = await this.marks.taskMarks(runKey, task);
    if (marks.length > 0) facts.marks = marks.join('\n');
    const commit = (await this.documents.latestBody(runKey, ARTIFACTS.commit.kind))?.trim();
    if (commit) facts.diff = tail(commit, NOTE_LINES, `in the commit note of run ${runKey}`);
    return Object.keys(facts).length > 0 ? facts : { note: 'the run stored no report' };
  }

  /** The parsed stored result of one reviewer of the run, or nothing when that reviewer stored none. */
  private async reviewResult(runKey: string, artifact: (typeof ARTIFACTS)['reviewCodeResult']) {
    const body = await this.documents.latestBody(runKey, artifact.kind);
    return body ? artifact.parse(body) : undefined;
  }

  /** The output of the build that failed, cut by `tail` with its whole text in the turn's folder. */
  private async buildOutput(turnKey: string, runKey: string | undefined): Promise<Facts> {
    const body = runKey ? await this.documents.latestBody(runKey, ENVIRONMENT_BUILD) : null;
    if (!runKey || !body) return {};
    const { output } = JSON.parse(body) as EnvironmentBuildFailure;
    return { output: await this.cut(turnKey, `${runKey}-environment-build.txt`, output) };
  }

  /** The failed and the passing log of a flaky check, read from its record, each cut by `tail` with its whole text in the turn's folder. */
  private async flakyLogs(turnKey: string, facts: Facts): Promise<Facts> {
    const logs = await this.flaky.logsOf(facts.runKey, facts.project, facts.check);
    if (!logs) return { note: 'the record of the check holds no logs' };
    return {
      failedLog: await this.cut(turnKey, `${facts.runKey}-flaky-failed.txt`, logs.failedLog),
      passedLog: await this.cut(turnKey, `${facts.runKey}-flaky-passed.txt`, logs.passedLog),
    };
  }

  /** The end of the failed step of main's failed job, with how many lines are left out; the whole log goes into the turn's folder and, for the fix task's run, into its own files. */
  private async failedJob(owner: string, repository: string | undefined, turnKey: string): Promise<Facts> {
    if (!repository) return {};
    const job = await this.host.failedMainJob(repository, owner);
    if (!job) return { note: 'no failed job of a workflow is listed for this main' };
    const whole = redact(job.trace);
    const file = `${repository}-${MAIN_FAILED_JOB_FILE}`;
    await this.files.write(turnKey, file, whole);
    const kept = wholeJobTrace(whole).slice(-LOG_LINES);
    const total = whole.trimEnd().split('\n').length;
    const left = total - kept.length;
    const where = `the whole log is in ${TURN_FILES}/${file}${job.url ? ` and at ${job.url}` : ''}.`;
    return {
      job: job.name,
      log: (left > 0 ? [`${left} of the log's ${total} lines are left out; ${where}`, ...kept] : kept).join('\n'),
      fixTask: `the run of the task that fixes this main gets this whole log as ${TURN_FILES}/${MAIN_FAILED_JOB_FILE}`,
    };
  }
}
