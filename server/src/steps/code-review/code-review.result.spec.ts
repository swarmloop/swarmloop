import { seedSession } from '../../testing/memory-agent-steps';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import 'reflect-metadata';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { RESULT_AS_BEFORE } from '../../agent-result/result-prompt';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { checkedSections, resultAnswer } from '../../testing/result-answer';
import { reviewDocuments, opinionOf } from './report/record';
import { tallyRound } from './round/review-round';
import { selectReviewers } from './round/review-select';
import { answerFor, boot, reportReply, result, seed, writeEnv } from './code-review.step.spec-helpers';

const SUMMARY_REVIEW = 'Looked at the parser.\n\nsummary:\n- the parser keeps the segment';

/** The stored events of a reviewer: what its agent said in each attempt. */
const saying = (said: string) => ({ agentText: async () => [said] });

const KINDS = ['review_code', 'review_code_result', 'review_report', 'review_report_result', 'handoff'];

/** Runs one code-review round. A step's script is answered in order, then every later launch gets the default answer. */
async function round(key: string, scripts: Record<string, string[]> = {}, chat = false) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-code-review-result-'));
  await writeEnv(root);
  gitWorktree(join(root, 'worktrees', key, 'billing-api'));
  const queues = new Map(Object.entries(scripts).map(([step, answers]) => [step, [...answers]]));
  const agent = jest.fn(async (input: AgentRunInput) =>
    result(queues.get(input.step.replace('code-review-', ''))?.shift() ?? answerFor(input.step), input.step),
  );
  const app = await boot(root, agent);
  try {
    if (chat) {
      await seedSession(app.get(AgentStepRepository), key, 'code-review-code', {
        runtime: 'cursor',
        chatId: 'code-chat',
        usd: 3,
        resultName: 'review_code',
      });
    }
    await seed(app, key);
    const done = await app.get(PipelineService).step('code-review', key);
    const documents = app.get(DocumentRepository);
    const stored = new Map<string, string | null>();
    for (const kind of KINDS) {
      stored.set(kind, await documents.latestBody(key, kind));
    }
    return {
      done,
      calls: agent.mock.calls.map((call) => call[0]),
      body: (kind: string) => stored.get(kind) ?? null,
    };
  } finally {
    await app.close();
  }
}

const CODE_SECTIONS = { quality: 'checked', security: 'checked', architecture: 'checked' };
const BEHAVIOR_SECTIONS = { regressions: 'checked', performance: 'checked' };

const block = (decision: string, review = 'notes') =>
  resultAnswer(review, { decision, review, summary: [], sections: CODE_SECTIONS });

describe('code-review step result blocks', () => {
  it('takes the decision of the block, not the one the prose says', async () => {
    const { done, body } = await round('PROJ-401', {
      code: [`decision: return\n\n${block('ok', 'Checked the parser.')}`],
    });
    expect(done.exitCode).toBe(0);
    expect(body('review_code')).toBe('Checked the parser.\ndecision: ok\n');
    expect(JSON.parse(body('review_code_result') ?? '{}')).toMatchObject({ decision: 'ok' });
  });

  it('stores the review as the review text followed by the decision line, and the result next to it', async () => {
    const review = resultAnswer('prose', {
      decision: 'ok',
      review: SUMMARY_REVIEW,
      summary: ['the parser keeps the segment'],
      sections: CODE_SECTIONS,
    });
    const { body } = await round('PROJ-402', { code: [review] });
    expect(body('review_code')).toBe(`${SUMMARY_REVIEW}\ndecision: ok\n`);
    expect(JSON.parse(body('review_code_result') ?? '{}')).toEqual({
      decision: 'ok',
      review: SUMMARY_REVIEW,
      summary: ['the parser keeps the segment'],
      sections: CODE_SECTIONS,
      notes: [],
    });
  });

  it('stores the report as sections and its result, and gives the handoff the summary of each review', async () => {
    const { body } = await round('PROJ-403', {
      report: [reportReply('Every check is ok.')],
      behavior: [
        resultAnswer('p', {
          decision: 'ok',
          review: 'Checked queries.',
          summary: ['queries are parameterized'],
          sections: BEHAVIOR_SECTIONS,
        }),
      ],
    });
    expect(body('review_report')).toContain('## ⏳ Waiting for CI · risk: low\n> Every check is ok.');
    expect(JSON.parse(body('review_report_result') ?? '{}')).toMatchObject({
      line: 'Every check is ok.',
      done: ['changed the field'],
    });
    expect(body('handoff')).toContain('queries are parameterized');
  });

  it('sends every error back once and takes the fixed block', async () => {
    const { done, calls } = await round('PROJ-404', { code: ['no block here', block('ok')] });
    expect(done.exitCode).toBe(0);
    const code = calls.filter((call) => call.step === 'code-review-code');
    expect(code).toHaveLength(2);
    expect(code[1].prompt).toContain('The result block of your last answer was not accepted');
    expect(code[1].prompt).toContain('no result block');
    expect(code[1].prompt).toContain('Answer with the result block only');
  });

  it('refuses an ok whose section holds a finding, and asks the agent again', async () => {
    const withFinding = resultAnswer('Checked the parser.', {
      decision: 'ok',
      review: 'Checked the parser.',
      summary: [],
      sections: { ...CODE_SECTIONS, architecture: 'The parser repeats the split of parse.ts.' },
    });
    const { done, calls, body } = await round('PROJ-413', { code: [withFinding, block('ok')] });
    expect(done.exitCode).toBe(0);
    const code = calls.filter((call) => call.step === 'code-review-code');
    expect(code).toHaveLength(2);
    expect(code[1].prompt).toContain('architecture holds a finding');
    expect(JSON.parse(body('review_code_result') ?? '{}')).toMatchObject({ decision: 'ok', sections: CODE_SECTIONS });
  });

  it('fails the step after a third invalid answer and names the errors', async () => {
    const wrong = block('approve');
    const { done, calls, body } = await round('PROJ-405', { code: [wrong, 'no block', wrong, wrong] });
    expect(done.exitCode).toBe(1);
    expect(done.message).toContain("the agent's result was not accepted");
    expect(done.message).toContain('decision');
    expect(calls.filter((call) => call.step === 'code-review-code')).toHaveLength(3);
    expect(body('review_code')).toBeNull();
  });

  it('asks a fresh chat for the whole result and a continued chat with one line', async () => {
    const fresh = await round('PROJ-406');
    const first = fresh.calls.find((call) => call.step === 'code-review-code');
    expect(first?.prompt).toContain('- decision (one of "ok", "return", required)');
    expect(first?.prompt).toContain('- summary (array of string, required)');
    const continued = await round('PROJ-407', {}, true);
    const next = continued.calls.find((call) => call.step === 'code-review-code');
    expect(next?.resumeChatId).toBe('code-chat');
    expect(next?.prompt).toContain(RESULT_AS_BEFORE);
    expect(next?.prompt).not.toContain('- decision (one of');
    const report = continued.calls.find((call) => call.step === 'code-review-report');
    expect(report?.prompt).toContain('- line (string, required)');
  });
});

describe('a reviewer killed after its block', () => {
  it('recovers a block that carries the reason of a reviewer answering implement', async () => {
    const answer = resultAnswer('Still so.', {
      decision: 'return',
      review: 'Still so.',
      summary: [],
      reason: 'The finding still holds.',
      sections: CODE_SECTIONS,
    });
    const documents = { latestBody: async () => null } as unknown as DocumentRepository;
    const selection = await selectReviewers(documents, saying(answer), {
      key: 'PROJ-412',
      runId: 412,
      fresh: false,
      retry: true,
      attemptId: 'aaa',
      counts: async () => false,
    });
    const kept = selection.kept.find((item) => item.kind === 'review_code');
    expect(kept?.decision).toBe('return');
    expect(kept?.body).toBe('Still so.\ndecision: return\nreason: The finding still holds.\n');
  });

  it('counts the block of the interrupted attempt and stores its result', async () => {
    const said = resultAnswer('Found it.', {
      decision: 'return',
      review: 'Found it.',
      summary: ['Found it.'],
      ...checkedSections('code'),
    });
    const documents = { latestBody: async () => null } as unknown as DocumentRepository;
    const selection = await selectReviewers(documents, saying(said), {
      key: 'PROJ-410',
      runId: 410,
      fresh: false,
      retry: true,
      attemptId: 'aaa',
      counts: async () => false,
    });
    const kept = selection.kept.find((item) => item.kind === 'review_code');
    expect(kept?.decision).toBe('return');
    expect(selection.pending.map((reviewer) => reviewer.name)).not.toContain('code');
    expect(selection.recovered.map((document) => document.kind)).toEqual(['review_code', 'review_code_result']);
    expect(selection.recovered).toEqual(reviewDocuments(opinionOf('review_code', kept!.result)));
  });
});

describe('a stored return on an unchanged diff', () => {
  const returned = {
    decision: 'return' as const,
    review: 'Authentication is missing.',
    summary: [],
    sections: CODE_SECTIONS,
  };

  it('is not kept, so its reviewer decides again', async () => {
    const stored = JSON.stringify(returned);
    const documents = {
      latestBody: async (_key: string, kind: string) => (kind === 'review_code_result' ? stored : null),
    } as unknown as DocumentRepository;
    const selection = await selectReviewers(documents, saying(''), {
      key: 'PROJ-411',
      runId: 411,
      fresh: false,
      retry: false,
      attemptId: null,
      counts: async () => true,
    });
    expect(selection.kept.map((item) => item.kind)).not.toContain('review_code');
    expect(selection.pending.map((reviewer) => reviewer.name)).toContain('code');
  });

  it('is counted, stored and reported with the decision the reviewer gave', () => {
    const kept = opinionOf('review_code', returned);
    const tally = tallyRound([kept], [], []);
    expect(tally.opinions.map((item) => item.decision)).toEqual(['return']);
    expect(tally.opinions[0].body).toBe('Authentication is missing.\ndecision: return\n');
  });
});
