import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { localTime } from '../../../lib/format/format';
import { useDecisions } from '../data/use-decisions';
import { FoldedSection } from './folded-section';
import { RequirementList } from './requirement-list';

/** The decisions, read when their section opens: the folded section mounts this only then. */
function DecisionList({ name, count }: { name: string; count: number }): ReactElement {
  const decisions = useDecisions(name, count);
  return (
    <Box component="ul" sx={{ m: 0, p: 0 }}>
      {(decisions ?? []).map((decision, index) => (
        <Box component="li" key={`${decision.at}-${index}`} sx={{ listStyle: 'none', py: 0.5 }}>
          <Typography variant="body2">{decision.text}</Typography>
          <Typography variant="caption" color="text.secondary">
            {decision.who} · {localTime(decision.at)}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** The sections folded under the board: the requirements of each milestone, and the decisions. */
export function BacklogSections({ view }: { view: BacklogView }): ReactElement {
  return (
    <Box component="section" aria-label="Backlog" sx={{ minWidth: 0, display: 'grid', gap: 1 }}>
      <FoldedSection title="Requirements" count={view.requirements.length}>
        {view.milestones.map((item) => {
          const own = view.requirements.filter((requirement) => requirement.milestone === item.number);
          return own.length === 0 ? null : (
            <Box key={item.number} sx={{ mb: 1 }}>
              <Typography variant="subtitle2" component="h3">{`M${item.number} · ${item.title}`}</Typography>
              <RequirementList requirements={own} tasks={view.tasks} />
            </Box>
          );
        })}
      </FoldedSection>
      <FoldedSection title="Decisions" count={view.decisionCount}>
        <DecisionList name={view.name} count={view.decisionCount} />
      </FoldedSection>
    </Box>
  );
}
