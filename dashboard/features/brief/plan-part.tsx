import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import type { RequirementsView } from '@contract/documents/requirements-view';
import { MarkdownBody } from '../../components/ui/markdown-body';
import { markOf } from '../run';
import { readPlanItem } from './plan-items';

const COMPACT = { '& p': { m: 0 }, minWidth: 0 };
const CODE = { fontFamily: 'var(--font-mono)', fontSize: 12.5, overflowWrap: 'anywhere' as const };

function Detail({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '64px minmax(0, 1fr)', gap: 1.5, color: 'text.secondary' }}>
      <Typography component="span" variant="caption" sx={{ fontFamily: 'var(--font-mono)' }}>
        {label}
      </Typography>
      <Box sx={{ ...CODE, display: 'grid', gap: 0.25 }}>{children}</Box>
    </Box>
  );
}

function PlanItemCard({
  item,
  number,
  revision,
}: {
  item: string;
  number: number;
  revision: PlanRevision | null;
}): ReactElement {
  const { title, sentences, files, proof, keep } = readPlanItem(item);
  const mark = markOf(revision, item);
  return (
    <Box
      component="li"
      sx={{
        display: 'grid',
        gridTemplateColumns: '28px minmax(0, 1fr)',
        gap: 1.5,
        py: 2,
        borderTop: 1,
        borderColor: 'divider',
      }}
    >
      <Typography
        component="span"
        variant="caption"
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          height: 22,
          textAlign: 'center',
          fontFamily: 'var(--font-mono)',
        }}
      >
        {number}
      </Typography>
      <Box sx={{ display: 'grid', gap: 1, minWidth: 0 }}>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'baseline' }}>
          {keep ? <Chip size="small" color="info" variant="outlined" label="keep" /> : null}
          {mark ? (
            <Chip size="small" color="primary" variant="outlined" label={mark === 'added' ? 'added' : 'changed'} />
          ) : null}
          <Typography
            component="h4"
            variant="subtitle2"
            sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}
          >
            {title}
          </Typography>
        </Box>
        {sentences.length > 0 ? (
          <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 0.75 }}>
            {sentences.map((sentence, index) => (
              <Box component="li" key={`${index}-${sentence}`} sx={COMPACT}>
                <MarkdownBody text={sentence} />
              </Box>
            ))}
          </Box>
        ) : null}
        {files.length > 0 ? (
          <Detail label="files">
            {files.map((file) => (
              <span key={file}>{file}</span>
            ))}
          </Detail>
        ) : null}
        {proof !== null ? <Detail label="proof">{proof}</Detail> : null}
      </Box>
    </Box>
  );
}

/** What the planner made of the brief: the plan's name and overview and its checklist, each item read as a person reads it. */
export function PlanPart({
  requirements,
  revision,
}: {
  requirements: RequirementsView | null;
  revision: PlanRevision | null;
}): ReactElement {
  const plan = requirements?.plan ?? null;
  if (plan === null) {
    return (
      <Typography color="text.secondary" sx={{ p: 2 }}>
        There is no plan yet. The planner writes it after the requirements.
      </Typography>
    );
  }
  return (
    <Box sx={{ p: 2, minWidth: 0 }}>
      {plan.name ? (
        <Typography variant="h6" component="h3">
          {plan.name}
        </Typography>
      ) : null}
      {plan.overview ? (
        <Box sx={{ maxWidth: '80ch', mb: 1 }}>
          <MarkdownBody text={plan.overview} />
        </Box>
      ) : null}
      <Box component="ol" aria-label="Plan checklist" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {plan.items.map((item, index) => (
          <PlanItemCard key={`${index}-${item}`} item={item} number={index + 1} revision={revision} />
        ))}
      </Box>
    </Box>
  );
}
