import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';

interface ImpactItem {
  capability: string;
  file: string;
  status: string;
}

function bullets(lines: string[]): string {
  return lines.length === 0 ? '' : `${lines.map((line) => `- ${line}`).join('\n')}\n`;
}

/** The stored `questions` document: one bullet per open question. No question is an empty body. */
export function renderQuestions(questions: string[]): string {
  return bullets(questions);
}

export function renderImpact(list: ImpactItem[]): string {
  return bullets(list.map((item) => `${item.capability} | ${item.file} | ${item.status}`));
}

function renderMechanism(item: Mechanism): string {
  const owners = item.owner.length > 0 ? item.owner.join(', ') : 'none';
  const reuse = item.reuse?.length ? item.reuse.map((use) => `${use.job} in ${use.place}`).join('; ') : 'none';
  const also = (item.also ?? []).map((place) => `also done in ${place.file} ${place.symbol}`);
  const fields = [item.name, owners, item.rule, reuse, ...(also.length > 0 ? [also.join('; ')] : [])];
  return (item.new ? [...fields, `new: ${item.why ?? ''}`] : fields).join(' | ');
}

/** The `mechanisms` document: one bullet per mechanism with its owners, rule, reuse and, for a new one, why. */
export function renderMechanisms(list: Mechanism[] = []): string {
  return bullets(list.map(renderMechanism));
}
