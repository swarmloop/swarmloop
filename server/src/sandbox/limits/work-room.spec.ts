import { RunningWork } from '../containers/running-work';
import { WorkRoom } from './work-room';
import type { WorkNeed } from './work-room';

const GB = 1024 ** 3;

const need = (gb: number, cpus = 1): WorkNeed => ({ memoryBytes: gb * GB, cpus });

/** A room of 14 GB (16 GB less a reserve of 2) and 8 CPUs over real running work. */
function roomOf(totalGb = 14, cpus = 8): { work: RunningWork; room: WorkRoom; woken: () => number } {
  const work = new RunningWork();
  const room = new WorkRoom(work);
  room.useSize(() => ({ totalBytes: totalGb * GB, cpus }));
  let woken = 0;
  room.onFree(() => (woken += 1));
  return { work, room, woken: () => woken };
}

describe('WorkRoom', () => {
  describe('the room and free memory', () => {
    it('is the total with nothing admitted, and less each admitted need', () => {
      const { room } = roomOf();
      expect(room.view()).toEqual({ totalBytes: 14 * GB, freeBytes: 14 * GB, cpus: 8 });
      expect(room.ask('a', need(3), 'agent')).toEqual({ fits: true });
      expect(room.view()?.freeBytes).toBe(11 * GB);
    });

    it('counts the last sample of a container that belongs to no start', () => {
      const { work, room } = roomOf();
      work.start('renderer', 'renderer');
      work.sample('renderer', { cpuPercent: 10, rssBytes: 1 * GB });
      expect(room.view()?.freeBytes).toBe(13 * GB);
    });

    it('counts a start once when it is asked again, and the sample of a linked container inside its need', () => {
      const { work, room } = roomOf();
      room.ask('a', need(3), 'agent');
      work.start('c', 'agent', { start: 'a', need: need(3) });
      work.sample('c', { cpuPercent: 10, rssBytes: 1 * GB });
      expect(room.ask('a', need(3), 'agent')).toEqual({ fits: true });
      expect(room.view()?.freeBytes).toBe(11 * GB);
    });

    it('is unknown while Docker is unknown, and then everything fits', () => {
      const room = new WorkRoom(new RunningWork());
      expect(room.view()).toBeUndefined();
      expect(room.ask('a', need(100, 100), 'agent')).toEqual({ fits: true });
      expect(room.has('a')).toBe(true);
    });

    it('says what is missing, in words', () => {
      const { room } = roomOf();
      room.ask('a', need(12.1), 'agent');
      expect(room.ask('b', need(2.7), 'agent')).toEqual({
        fits: false,
        text: 'waiting for memory: needs 2.7 GB, 1.9 GB free',
      });
    });
  });

  describe('memory kept for an older refused start', () => {
    function crowded(): { room: WorkRoom } {
      const { room } = roomOf();
      room.ask('run', need(10), 'agent');
      expect(room.ask('old', need(6), 'agent').fits).toBe(false);
      return { room };
    }

    it('refuses a younger small start although it would fit beside what runs', () => {
      const { room } = crowded();
      expect(room.ask('small', need(1), 'setup')).toEqual({
        fits: false,
        text: 'waiting for memory: needs 1.0 GB, 0.0 GB free',
      });
    });

    it('lets the older start and then the younger one in when the running start ends', () => {
      const { room } = crowded();
      room.ask('small', need(1), 'setup');
      room.leave('run');
      expect(room.ask('old', need(6), 'agent')).toEqual({ fits: true });
      expect(room.ask('small', need(1), 'setup')).toEqual({ fits: true });
    });

    it('gives the room back to the younger start when the older one is forgotten', () => {
      const { room } = crowded();
      expect(room.ask('small', need(1), 'setup').fits).toBe(false);
      room.forget('old');
      expect(room.ask('small', need(1), 'setup')).toEqual({ fits: true });
    });
  });

  describe('the order of the line', () => {
    it('keeps what a start lacks only from the starts after it in its line, however late each was refused', () => {
      const { room } = roomOf();
      room.ask('run', need(10), 'agent');
      expect(room.ask('later', need(5), 'setup', 2).fits).toBe(false);
      room.leave('run');
      expect(room.ask('earlier', need(10), 'agent', 1)).toEqual({ fits: true });
      expect(room.ask('later', need(5), 'setup', 2).fits).toBe(false);
      room.leave('earlier');
      expect(room.ask('later', need(5), 'setup', 2)).toEqual({ fits: true });
    });
  });

  describe('the arrival numbers', () => {
    it('grow with every call, whichever line asks', () => {
      const { room } = roomOf();
      const numbers = [room.arrival(), room.arrival(), room.arrival()];
      expect(numbers[1]).toBeGreaterThan(numbers[0]);
      expect(numbers[2]).toBeGreaterThan(numbers[1]);
    });

    it('keep what an older start lacks from every later start, however late it is refused', () => {
      const { room } = roomOf();
      room.ask('run', need(10), 'agent');
      const older = room.arrival();
      const later = room.arrival();
      expect(room.ask('old', need(6), 'agent', older).fits).toBe(false);
      expect(room.ask('small', need(1), 'check', later)).toEqual({
        fits: false,
        text: 'waiting for memory: needs 1.0 GB, 0.0 GB free',
      });
      room.leave('run');
      expect(room.ask('old', need(6), 'agent', older)).toEqual({ fits: true });
      expect(room.ask('small', need(1), 'check', later)).toEqual({ fits: true });
    });
  });

  describe('a need larger than the room', () => {
    it('waits while anything is admitted, runs alone, and the next start fits after it ends', () => {
      const { room } = roomOf();
      room.ask('run', need(1), 'agent');
      expect(room.ask('big', need(20), 'agent').fits).toBe(false);
      room.leave('run');
      expect(room.ask('big', need(20), 'agent')).toEqual({ fits: true });
      expect(room.ask('next', need(1), 'agent').fits).toBe(false);
      room.leave('big');
      expect(room.ask('next', need(1), 'agent')).toEqual({ fits: true });
    });

    it('keeps the room from younger starts while it waits, so it is not passed for ever', () => {
      const { room } = roomOf();
      room.ask('run', need(1), 'agent');
      room.ask('big', need(20), 'agent');
      expect(room.ask('small', need(1), 'agent').fits).toBe(false);
      room.leave('run');
      expect(room.ask('big', need(20), 'agent').fits).toBe(true);
    });
  });

  describe('a room that a container of no start fills', () => {
    it('lets a start run alone when nothing is admitted, so nothing waits for ever', () => {
      const { work, room } = roomOf();
      work.start('renderer', 'renderer');
      work.sample('renderer', { cpuPercent: 10, rssBytes: 2 * GB });
      expect(room.ask('big', need(14), 'agent')).toEqual({ fits: true });
      expect(room.ask('next', need(1), 'agent').fits).toBe(false);
    });
  });

  describe('the CPU bound', () => {
    it('lets agents start while their cores stay within Docker’s CPUs, and says why the next waits', () => {
      const { room } = roomOf(100);
      for (let index = 0; index < 8; index += 1) {
        expect(room.ask(`reviewer-${index}`, need(0.3), 'agent')).toEqual({ fits: true });
      }
      expect(room.ask('reviewer-8', need(0.3), 'agent')).toEqual({
        fits: false,
        text: 'waiting for CPU: needs 1.0 CPUs, 0.0 free',
      });
      room.leave('reviewer-0');
      expect(room.ask('reviewer-8', need(0.3), 'agent')).toEqual({ fits: true });
    });

    it('does not bound a setup or a check by the cores', () => {
      const { room } = roomOf(100);
      for (let index = 0; index < 8; index += 1) {
        room.ask(`agent-${index}`, need(0.3), 'agent');
      }
      expect(room.ask('setup', need(1, 4), 'setup')).toEqual({ fits: true });
      expect(room.ask('check', need(1, 4), 'check')).toEqual({ fits: true });
    });
  });

  describe('a container whose last sample grows over its need', () => {
    it('takes room from the next start', () => {
      const { work, room } = roomOf();
      room.ask('a', need(3), 'agent');
      work.start('c', 'agent', { start: 'a', need: need(3) });
      expect(room.ask('probe', need(9), 'agent').fits).toBe(true);
      room.leave('probe');
      work.sample('c', { cpuPercent: 50, rssBytes: 6 * GB });
      expect(room.ask('next', need(9), 'agent')).toEqual({
        fits: false,
        text: 'waiting for memory: needs 9.0 GB, 8.0 GB free',
      });
    });
  });

  describe('wakes', () => {
    function waiting(): ReturnType<typeof roomOf> {
      const set = roomOf();
      set.room.ask('a', need(1), 'agent');
      set.work.start('c', 'agent', { start: 'a', need: need(1) });
      set.work.sample('c', { cpuPercent: 10, rssBytes: 6 * GB });
      set.room.ask('b', need(9), 'agent');
      return set;
    }

    it('wakes once for a sample that frees memory, and nobody for one that frees nothing', () => {
      const { work, room, woken } = waiting();
      work.sample('c', { cpuPercent: 10, rssBytes: 4 * GB });
      expect(woken()).toBe(1);
      // The woken line asks again and a start is still refused, so the mark is the memory in use now: 4 GB.
      expect(room.ask('d', need(11), 'agent').fits).toBe(false);
      work.sample('c', { cpuPercent: 10, rssBytes: 4 * GB });
      work.sample('c', { cpuPercent: 10, rssBytes: 5 * GB });
      expect(woken()).toBe(1);
    });

    it('wakes nobody for a sample that falls back only part of the way after a rise', () => {
      const { work, woken } = waiting();
      work.sample('c', { cpuPercent: 10, rssBytes: 7 * GB });
      work.sample('c', { cpuPercent: 10, rssBytes: 6.5 * GB });
      expect(woken()).toBe(0);
    });

    it('wakes nobody for a sample under the need, which counts the need and not the sample', () => {
      const { work, room, woken } = roomOf();
      room.ask('a', need(3), 'agent');
      work.start('c', 'agent', { start: 'a', need: need(3) });
      work.sample('c', { cpuPercent: 10, rssBytes: 2 * GB });
      room.ask('b', need(12), 'agent');
      work.sample('c', { cpuPercent: 10, rssBytes: 1 * GB });
      expect(woken()).toBe(0);
    });

    it('wakes nobody for a sample while no start is refused', () => {
      const { work, room, woken } = roomOf();
      room.ask('a', need(1), 'agent');
      work.start('c', 'agent', { start: 'a', need: need(1) });
      work.sample('c', { cpuPercent: 10, rssBytes: 6 * GB });
      work.sample('c', { cpuPercent: 10, rssBytes: 2 * GB });
      expect(woken()).toBe(0);
    });

    it('wakes when a container ends while a start is refused', () => {
      const { work, woken } = waiting();
      work.end('c');
      expect(woken()).toBe(1);
    });

    it('wakes for a leave and a forget that removed something, and for nothing else', () => {
      const { room, woken } = roomOf();
      room.ask('a', need(1), 'agent');
      room.leave('a');
      expect(woken()).toBe(1);
      room.leave('a');
      room.forget('unknown');
      expect(woken()).toBe(1);
      room.enter('x', need(1), 'agent');
      expect(room.ask('big', need(30), 'agent').fits).toBe(false);
      room.forget('big');
      expect(woken()).toBe(2);
    });
  });
});
