import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { briefMounts, deliverInstructions, epicBriefMounts, imagesMount, launchMounts, readOnlyTree } from './args';
import { buildAgentArgs, reviewBriefMount, spillPrompt } from '../run/runner';

describe('buildAgentArgs', () => {
  const mounts = [{ hostPath: '/tmp/worktrees/PROJ-1/demo', containerPath: '/work/demo' }];

  it('asks the cursor agent in ask mode', () => {
    const args = buildAgentArgs('agent', {
      model: 'grok-4.7',
      prompt: 'read the worktrees',
      mounts,
      resumeChatId: null,
      mode: 'ask',
      tools: 'write',
    });
    expect(args).toContain('--mode');
    expect(args[args.indexOf('--mode') + 1]).toBe('ask');
    expect(args).not.toContain('--force');
    expect(args.at(-1)).toBe('read the worktrees');
  });

  it('leaves the editing agent on the cli default', () => {
    const args = buildAgentArgs('agent', {
      model: 'grok-4.7',
      prompt: 'write the server',
      mounts,
      resumeChatId: null,
      mode: 'agent',
      tools: 'write',
    });
    expect(args).not.toContain('--mode');
    expect(args).toContain('--force');
    expect(args[args.indexOf('--sandbox') + 1]).toBe('disabled');
    expect(args).toContain('--model');
  });

  it('resumes the editing agent without a mode flag', () => {
    const args = buildAgentArgs('agent', {
      model: 'grok-4.7',
      prompt: 'write the server',
      mounts,
      resumeChatId: 'chat-1',
      mode: 'agent',
      tools: 'write',
    });
    expect(args).not.toContain('--mode');
    expect(args).toContain('--resume');
    expect(args).toContain('--force');
  });

  it('does not pass cursor mode to claude', () => {
    const args = buildAgentArgs('claude', {
      model: 'grok-4.7',
      prompt: 'read the worktrees',
      mounts,
      resumeChatId: null,
      mode: 'ask',
      tools: 'write',
    });
    expect(args).not.toContain('--mode');
    expect(args).not.toContain('--trust');
    expect(args).not.toContain('--workspace');
    expect(args).toContain('--include-partial-messages');
    expect(args).toContain('--verbose');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
    expect(args.at(-1)).toBe('read the worktrees');
  });
});

describe('claude launch args', () => {
  it.each(['agent', 'plan', 'ask'])('disallow the tools that outlive a turn in %s mode', (mode) => {
    const args = buildAgentArgs('claude', {
      model: 'm',
      prompt: 'p',
      mounts: [{ hostPath: '/tmp/demo', containerPath: '/work/demo' }],
      resumeChatId: null,
      mode,
      tools: 'write',
    });
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe(
      'Monitor,ScheduleWakeup,CronCreate,CronDelete,CronList,RemoteTrigger',
    );
  });
});

describe('review brief mount', () => {
  it('mounts briefs for every turn of a shared chat', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-review-brief-'));
    const mount = { hostPath: join(root, 'briefs'), containerPath: '/work/brief', readonly: true };
    expect(reviewBriefMount(root, 'commit')).toBeNull();
    expect(reviewBriefMount(root, 'chat')).toBeNull();
    expect(reviewBriefMount(root, 'implement')).toEqual(mount);
    expect(reviewBriefMount(root, 'plan-improve')).toEqual(mount);
    expect(reviewBriefMount(root, 'code-review-quality')).toEqual(mount);
    expect(reviewBriefMount(root, 'code-review-report')).toEqual(mount);
    expect(reviewBriefMount(root, 'backlog-plan')).toEqual(mount);
  });

  it('adds no second brief mount when a backlog-plan prompt spilled', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-review-brief-'));
    const spilled = spillPrompt('a'.repeat(100_001), root, 'backlog-plan').mounts;
    expect(briefMounts(root, 'backlog-plan', spilled)).toEqual(spilled);
    expect(briefMounts(root, 'backlog-plan', [])).toHaveLength(1);
  });
});

describe('spillPrompt', () => {
  it('leaves a short prompt as the command argument', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    const delivered = spillPrompt('read the worktrees', root, 'code-review-quality');
    expect(delivered.text).toBe('read the worktrees');
    expect(delivered.mounts).toEqual([]);
  });

  it('writes a long prompt where the sandbox can read it', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    const prompt = `${'a'.repeat(100_000)}\nrest of the brief`;
    const delivered = spillPrompt(prompt, root, 'code-review/quality');
    expect(delivered.text).toContain('Read /work/brief/code-review-quality.md');
    expect(Buffer.byteLength(delivered.text)).toBeLessThan(100_000);
    expect(delivered.mounts).toEqual([
      { hostPath: join(root, 'briefs'), containerPath: '/work/brief', readonly: true },
    ]);
    expect(readFileSync(join(root, 'briefs', 'code-review-quality.md'), 'utf8')).toBe(prompt);
  });

  it('keeps a mount point for the run files inside the read-only brief', () => {
    const spilled = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    spillPrompt('a'.repeat(100_001), spilled, 'backlog-plan');
    expect(existsSync(join(spilled, 'briefs', 'attachments'))).toBe(true);
    const shared = mkdtempSync(join(tmpdir(), 'swarmloop-review-brief-'));
    reviewBriefMount(shared, 'code-review-quality');
    expect(existsSync(join(shared, 'briefs', 'attachments'))).toBe(true);
  });
});

describe('deliverInstructions', () => {
  const brief = (root: string) => ({ hostPath: join(root, 'briefs'), containerPath: '/work/brief', readonly: true });

  it('writes the instructions of a Claude launch to a file in the brief folder, which one read-only mount holds', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-'));
    const delivered = deliverInstructions(
      'the skill',
      'the message',
      runtimeFor('claude'),
      root,
      'code-review/quality',
    );
    expect(delivered).toEqual({
      prompt: 'the message',
      instructionsFile: '/work/brief/instructions/code-review-quality.md',
      mounts: [brief(root)],
    });
    expect(readFileSync(join(root, 'briefs', 'instructions', 'code-review-quality.md'), 'utf8')).toBe('the skill');
  });

  it('also heads the message of a Claude launch with the instructions when asked to repeat them', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-'));
    const delivered = deliverInstructions('the skill', 'the message', runtimeFor('claude'), root, 'plan', true);
    expect(delivered).toEqual({
      prompt: 'the skill\n\nthe message',
      instructionsFile: '/work/brief/instructions/plan.md',
      mounts: [brief(root)],
    });
    expect(readFileSync(join(root, 'briefs', 'instructions', 'plan.md'), 'utf8')).toBe('the skill');
  });

  it('keeps one brief mount when the message spilled to a file too', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-'));
    const instructed = deliverInstructions('the skill', 'a'.repeat(100_001), runtimeFor('claude'), root, 'implement');
    const spilled = spillPrompt(instructed.prompt, root, 'implement');
    expect(briefMounts(root, 'implement', [...instructed.mounts, ...spilled.mounts])).toEqual([brief(root)]);
  });

  it('puts the instructions of a Codex launch at the head of the message and writes no file', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-'));
    const delivered = deliverInstructions('the skill', 'the message', runtimeFor('codex'), root, 'implement');
    expect(delivered).toEqual({ prompt: 'the skill\n\nthe message', mounts: [] });
    expect(existsSync(join(root, 'briefs', 'instructions'))).toBe(false);
  });

  it('changes nothing for a launch with no instructions', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-'));
    expect(deliverInstructions(undefined, 'the message', runtimeFor('claude'), root, 'implement')).toEqual({
      prompt: 'the message',
      mounts: [],
    });
  });
});

describe('readOnlyTree', () => {
  it('mounts the tree read-only for codex in plan and ask modes', () => {
    expect(readOnlyTree(runtimeFor('codex'), 'plan')).toBe(true);
    expect(readOnlyTree(runtimeFor('codex'), 'ask')).toBe(true);
  });

  it('keeps the tree writable for codex in agent mode or with no mode', () => {
    expect(readOnlyTree(runtimeFor('codex'), 'agent')).toBe(false);
    expect(readOnlyTree(runtimeFor('codex'), undefined)).toBe(false);
  });

  it('keeps the tree writable for another runtime in plan mode', () => {
    expect(readOnlyTree(runtimeFor('cursor'), 'plan')).toBe(false);
    expect(readOnlyTree(runtimeFor('claude'), 'plan')).toBe(false);
  });
});

describe('launchMounts', () => {
  const tree = { hostPath: '/run/worktrees/PROJ-1/api', containerPath: '/work/api' };
  const copy = { hostPath: '/run/worktrees/PROJ-1/web', containerPath: '/work/web', scratch: true };

  it('marks every mount read-only on a read-only tree but a scratch copy, which the agent may write', () => {
    expect(launchMounts([tree, copy], true)).toEqual([{ ...tree, readonly: true }, copy]);
  });

  it('leaves every mount as it is on a writable tree', () => {
    expect(launchMounts([tree, copy], false)).toEqual([tree, copy]);
  });
});

describe('images mount', () => {
  it('mounts a folder with pictures read only at /work/brief/images', () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmloop-images-'));
    mkdirSync(join(dir, 'plan'));
    writeFileSync(join(dir, 'plan', 'a.png'), 'x');
    expect(imagesMount(dir)).toEqual({ hostPath: dir, containerPath: '/work/brief/images', readonly: true });
  });

  it('mounts nothing for an empty or missing folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmloop-images-'));
    expect(imagesMount(dir)).toBeNull();
    expect(imagesMount(join(dir, 'missing'))).toBeNull();
  });

  it('makes an empty images folder in the brief, as a mount point', () => {
    const state = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    spillPrompt('x'.repeat(100_001), state, 'implement');
    expect(existsSync(join(state, 'briefs', 'images'))).toBe(true);
  });
});

describe('epic brief mounts', () => {
  function folders(key: string, files: { attachments?: boolean; images?: boolean }) {
    const base = mkdtempSync(join(tmpdir(), `swarmloop-epic-${key}-`));
    const attachments = join(base, 'attachments');
    const images = join(base, 'images');
    mkdirSync(attachments);
    mkdirSync(images);
    if (files.attachments) writeFileSync(join(attachments, 'spec.md'), 'x');
    if (files.images) {
      mkdirSync(join(images, 'plan'));
      writeFileSync(join(images, 'plan', 'a.png'), 'x');
    }
    return { key, attachments, images };
  }

  it('mounts the folders with files read only under the epic key, the nearest epic first', () => {
    const state = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    const near = folders('EPIC-2', { attachments: true, images: true });
    const far = folders('EPIC-1', { attachments: true, images: true });
    expect(epicBriefMounts(state, [near, far])).toEqual([
      { hostPath: near.attachments, containerPath: '/work/brief/epics/EPIC-2/attachments', readonly: true },
      { hostPath: near.images, containerPath: '/work/brief/epics/EPIC-2/images', readonly: true },
      { hostPath: far.attachments, containerPath: '/work/brief/epics/EPIC-1/attachments', readonly: true },
      { hostPath: far.images, containerPath: '/work/brief/epics/EPIC-1/images', readonly: true },
    ]);
  });

  it('mounts nothing for empty or missing folders, or for no epic', () => {
    const state = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    const empty = folders('EPIC-1', {});
    const missing = { key: 'EPIC-3', attachments: join(state, 'none'), images: join(state, 'none-either') };
    expect(epicBriefMounts(state, [empty, missing])).toEqual([]);
    expect(epicBriefMounts(state, [])).toEqual([]);
    expect(existsSync(join(state, 'briefs', 'epics'))).toBe(false);
  });

  it('makes a mount point in the brief for each mounted folder only', () => {
    const state = mkdtempSync(join(tmpdir(), 'swarmloop-brief-'));
    epicBriefMounts(state, [folders('EPIC-1', { images: true })]);
    expect(existsSync(join(state, 'briefs', 'epics', 'EPIC-1', 'images'))).toBe(true);
    expect(existsSync(join(state, 'briefs', 'epics', 'EPIC-1', 'attachments'))).toBe(false);
  });
});
