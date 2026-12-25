import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { fetchContextTable, parseContextMarkdown } from './context-windows';

const PAGE = `
| Feature | Claude Opus 5.6 |
| --- | --- |
| Context window | 1M tokens |

| Model | Capabilities: Context window | Max output |
| --- | --- | --- |
| [Claude Opus 5.6](https://platform.claude.com/docs/en/about-claude/models/whats-new) | 1M tokens | 128k tokens |
| Claude Haiku 5.5 | 200K tokens | 64k tokens |
| Claude Haiku 5.5 | 1M tokens | 64k tokens |
| Claude Old | - | 8k tokens |
`;

describe('context windows', () => {
  it('reads a linked model name, 1M and 200K, and leaves out a cell it cannot read', () => {
    expect(parseContextMarkdown(PAGE)).toEqual({ 'claude-opus-5.6': 1_000_000, 'claude-haiku-5.5': 200_000 });
  });

  it('gives no model for a table without a context window column', () => {
    expect(parseContextMarkdown('| Model | Output |\n| --- | --- |\n| Claude Opus 5.6 | 128k tokens |')).toEqual({});
  });

  describe('fetchContextTable', () => {
    it('reads the page the runtime names', async () => {
      const urls: string[] = [];
      const fetchPage = (url: unknown) => {
        urls.push(String(url));
        return Promise.resolve(new Response(PAGE, { status: 200 }));
      };
      expect(await fetchContextTable('claude', fetchPage)).toEqual(parseContextMarkdown(PAGE));
      expect(urls).toEqual([runtimeFor('claude').contextSource]);
    });

    it('gives null without reading anything for a runtime that names no page', async () => {
      const fetchPage = () => Promise.reject(new Error('must not fetch'));
      expect(await fetchContextTable('codex', fetchPage)).toBeNull();
      expect(await fetchContextTable('cursor', fetchPage)).toBeNull();
    });

    it('throws on a page that is not ok, holds no context window or cannot be fetched', async () => {
      const source = runtimeFor('claude').contextSource;
      const page = (response: () => Promise<Response>) => fetchContextTable('claude', response);
      await expect(page(() => Promise.resolve(new Response('no', { status: 503 })))).rejects.toThrow(
        `the context page ${source} answered 503`,
      );
      await expect(
        page(() => Promise.resolve(new Response('| Model |\n| --- |\n| A |', { status: 200 }))),
      ).rejects.toThrow(`the context page ${source} holds no context window`);
      await expect(page(() => Promise.reject(new Error('network down')))).rejects.toThrow('network down');
    });
  });
});
