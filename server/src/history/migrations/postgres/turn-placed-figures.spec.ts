import { DataSource } from 'typeorm';
import { plannerDatabase } from '../../../pipeline/backlog/planner/planner.spec-helpers';
import { TurnPlacedFigures1801300000000 } from './1801300000000-turn-placed-figures';

describe('TurnPlacedFigures1801300000000', () => {
  it('gives a turn that ended the whole spend it put in, and a turn still open none, and does so again on a second run', async () => {
    const db = await plannerDatabase();
    try {
      const id = await db.addBacklog();
      const turn = (turnKey: string, status: 'running' | 'done', finishedAt: string | null) => ({
        backlogId: id,
        turnKey,
        status,
        reason: '',
        nextTryAt: null,
        createdAt: '2026-11-12T10:00:00Z',
        finishedAt,
        usd: 1.5,
        tokensIn: 100,
        tokensOut: 20,
      });
      await db.chat.saveTurn(turn('open', 'running', null));
      await db.chat.saveTurn(turn('ended', 'done', '2026-11-12T11:00:00Z'));
      const data = db.app.get(DataSource);
      const placed = async () =>
        data.query<{ turn_key: string; placed_usd: number; placed_tokens_in: number; placed_tokens_out: number }[]>(
          'SELECT turn_key, placed_usd, placed_tokens_in, placed_tokens_out FROM backlog_turns ORDER BY turn_key',
        );

      for (let round = 0; round < 2; round++) {
        const runner = data.createQueryRunner();
        await new TurnPlacedFigures1801300000000().up(runner);
        await runner.release();
        expect(await placed()).toEqual([
          { turn_key: 'ended', placed_usd: 1.5, placed_tokens_in: 100, placed_tokens_out: 20 },
          { turn_key: 'open', placed_usd: 0, placed_tokens_in: 0, placed_tokens_out: 0 },
        ]);
      }
    } finally {
      await db.close();
    }
  });
});
