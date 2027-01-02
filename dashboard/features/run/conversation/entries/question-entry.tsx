import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { FlowItem } from '@contract/api';
import { AttachedFiles } from '../../../../components/images/attached-files';
import { MarkdownBody } from '../../../../components/ui/markdown-body';
import { answerPresentation } from '../../../../lib/answer-field';
import { QuestionCard } from '../../flow/question-card';
import { Bubble, BubbleProvider } from '../../transcript/bubble';

const PLANNER = { kind: 'agent', name: 'Planner' } as const;

/** The id of the card of the question that came from this plan chat entry. */
const questionAnchor = (entry: string): string => `question-${entry}`;

/** Scrolls the conversation to the card of a question and puts the focus on it. */
export function goToQuestion(entry: string): void {
  const card = document.getElementById(questionAnchor(entry));
  card?.scrollIntoView({ block: 'center' });
  card?.focus({ preventScroll: true });
}

/**
 * An open question, or an open paste request, as the planner's message marked `Question for you` in the accent color.
 * It has no answer field: the person answers by writing in the message box. One that has its answer reads `Answered`
 * and shows the answer under the question. A question a planner still holds names it: `Asked the epic's planner` or
 * `Asked the backlog's planner`. One the person holds, a passed-on one too, reads `Question for you`, with the planner's line as a side in the card.
 */
export function QuestionEntry({ item }: { item: FlowItem }): ReactElement {
  const presentation = answerPresentation(item);
  const answered = item.answer.trim() !== '';
  const title = answered
    ? 'Answered'
    : item.holder
      ? `Asked the ${item.holder === 'epic' ? "epic's" : "backlog's"} planner`
      : 'Question for you';
  return (
    <BubbleProvider value={{ actor: PLANNER, time: '', grouped: false, problem: null, eventId: '' }}>
      <Bubble
        side="left"
        type="agent"
        anchor={item.parts?.entry ? questionAnchor(item.parts.entry) : undefined}
        title={title}
      >
        <Box sx={{ textAlign: 'left' }}>
          {answered ? (
            <>
              {presentation.heading ? (
                <MarkdownBody text={presentation.heading} />
              ) : (
                <Typography variant="body2">{`Please paste: ${presentation.label}`}</Typography>
              )}
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {item.answer}
              </Typography>
              <AttachedFiles files={item.parts?.attachments ?? []} />
            </>
          ) : presentation.heading ? (
            <QuestionCard item={item} />
          ) : (
            <Typography variant="body2">{`Please paste: ${presentation.label}`}</Typography>
          )}
        </Box>
      </Bubble>
    </BubbleProvider>
  );
}
