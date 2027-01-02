import type { RunEntity } from '../../../history/entities';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { openQuestions } from '../../shared/questions/answers';
import type { PersonHeld } from '../../shared/questions/person-questions';
import type { StoredQuestion } from '../../shared/questions/question-parts';
import { changeCopies } from '../../shared/questions/epic-copies';
import type { QuestionHolds } from '../../shared/questions/question-holds';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { questionTask } from '../../shared/subtasks/subtask-question-line';

interface CopiesDeps {
  subtasks: SubtaskOps;
  documents: DocumentRepository;
  holds: QuestionHolds;
}

/**
 * The lines the pass put among the epic's questions and the lines it dropped, written through the one writer of the
 * copies, so a line another writer added meanwhile stays. A put line whose part is among `partRuns` is recorded on it
 * with the ids of its asks and who holds it.
 */
export async function writeCopies(
  deps: CopiesDeps,
  run: RunEntity,
  read: {
    asked: string;
    carried: string[];
    placed: PersonHeld & { contract: string };
    ids: ReadonlyMap<string, string[]>;
    partRuns: RunEntity[];
  },
): Promise<{ lines: string[]; parts: StoredQuestion[] }> {
  const { placed, partRuns } = read;
  const put = placed.lines.filter((line) => !read.carried.includes(line));
  const dropped = openQuestions(read.asked, []).filter((line) => !placed.lines.includes(line));
  if (put.length === 0 && dropped.length === 0) return { lines: placed.lines, parts: placed.parts };
  const ofBacklog = put.length > 0 ? await deps.holds.ofBacklog(run) : false;
  const holder = ofBacklog ? 'backlog' : 'person';
  // A question asked in this pass holds the part that asked now, before its copy is stored: a pass that ends early asks again.
  await deps.subtasks.holdAsked(
    run,
    put.flatMap((line) => questionTask(line) ?? []),
    partRuns,
    ofBacklog,
  );
  const partOf = (line: string) => partRuns.find((part) => part.taskId === questionTask(line));
  return changeCopies(deps.documents, run, {
    // The decisions handed down for the dropped lines are stored first, so a pass that ends early does not lose them.
    ...(dropped.length > 0 ? { contract: placed.contract } : {}),
    put: put.flatMap((line) => {
      const parts = placed.parts.find((item) => item.question === line);
      const part = partOf(line);
      if (!parts) return [];
      return [{ line, parts, ...(part ? { sent: { part, questions: read.ids.get(line) ?? [], holder } } : {}) }];
    }),
    drop: {
      lines: dropped,
      parts: partRuns.filter((part) => dropped.some((line) => questionTask(line) === part.taskId)),
    },
  });
}
