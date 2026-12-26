import { unallowedReads } from '../requirement-reads/outside-reads.spec-helpers';
import { withAttachments } from './attachments-section';

const PROMPT = 'Do not look outside the working directory.\n\nBuild the screen.';

describe('withAttachments', () => {
  it('gives the prompt as it is when the run and its epics have no files', () => {
    expect(withAttachments(PROMPT, [])).toBe(PROMPT);
    expect(withAttachments(PROMPT, [], [{ key: 'EPIC-1', names: [], images: false }])).toBe(PROMPT);
  });

  it('says where the files the checks kept are, read only, and allows reading them', () => {
    const prompt = withAttachments(PROMPT, [], [], true);
    expect(prompt).toContain('Attachments:');
    expect(prompt).toContain('- /work/brief/images/check-files/');
    expect(unallowedReads(prompt)).toEqual([]);
  });

  it('lists the check files beside the run own files', () => {
    const prompt = withAttachments(PROMPT, ['a.md'], [], true);
    expect(prompt).toContain('- /work/brief/attachments/a.md');
    expect(prompt).toContain('- /work/brief/images/check-files/');
    expect(unallowedReads(prompt)).toEqual([]);
  });

  it('gives the prompt as it is when the checks kept no files', () => {
    expect(withAttachments(PROMPT, [], [], false)).toBe(PROMPT);
  });

  it('lists the files of the run alone as before, whatever the epics argument', () => {
    const own = withAttachments(PROMPT, ['a.md']);
    expect(own).toContain(
      'Attachments:\nFiles sent with this run. They are read only.\n- /work/brief/attachments/a.md',
    );
    expect(withAttachments(PROMPT, ['a.md'], [])).toBe(own);
    expect(own).not.toContain('/work/brief/epics');
  });

  it('says where the files and pictures of an epic are, read only, beside the run own', () => {
    const prompt = withAttachments(PROMPT, ['a.md'], [{ key: 'EPIC-1', names: ['spec.pdf'], images: true }]);
    expect(prompt).toContain('- /work/brief/attachments/a.md');
    expect(prompt).toContain('Files of the epic EPIC-1, read only:\n- /work/brief/epics/EPIC-1/attachments/spec.pdf');
    expect(prompt).toContain("- /work/brief/epics/EPIC-1/images/ (the epic's pictures: its approved pictures");
    expect(unallowedReads(prompt)).toEqual([]);
  });

  it('names only the epic folders that are mounted, for a part whose run has no files', () => {
    const pictures = withAttachments(PROMPT, [], [{ key: 'EPIC-1', names: [], images: true }]);
    expect(pictures).toContain('/work/brief/epics/EPIC-1/images/');
    expect(pictures).not.toContain('epics/EPIC-1/attachments');
    expect(pictures).not.toContain('Files sent with this run');
    expect(unallowedReads(pictures)).toEqual([]);
    const files = withAttachments(PROMPT, [], [{ key: 'EPIC-1', names: ['a.md'], images: false }]);
    expect(files).not.toContain('epics/EPIC-1/images');
    expect(unallowedReads(files)).toEqual([]);
  });

  it('lists each epic above the run, the nearest first', () => {
    const prompt = withAttachments(
      PROMPT,
      [],
      [
        { key: 'EPIC-2', names: ['near.md'], images: false },
        { key: 'EPIC-1', names: ['far.md'], images: false },
      ],
    );
    expect(prompt.indexOf('EPIC-2/attachments/near.md')).toBeLessThan(prompt.indexOf('EPIC-1/attachments/far.md'));
    expect(unallowedReads(prompt)).toEqual([]);
  });
});
