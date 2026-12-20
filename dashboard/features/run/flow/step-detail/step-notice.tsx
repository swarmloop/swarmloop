import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { interruptionSentence } from '@contract/states/interruption';
import { restartWaitSentence } from '@contract/states/restart-wait';
import Undo from '@mui/icons-material/Undo';
import type { FlowView, VisitView } from '@contract/api';
import { localTime } from '../../../../lib/format/format';
import { runPath } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';

/** What a person reads on the link to the step that sent the work back. */
const SENDER_LINK: Record<string, string> = {
  'code-review': 'Open the review',
  checks: 'Open the checks',
  pipeline: 'Open CI',
};

/** What the step window says under its header: why work came back, with a link to the step that sent it, that the server restarted, or that an attempt was cut. */
export function StepNotice({
  runKey,
  sentBack,
  cameBack,
  restartedAt,
  interruption,
}: {
  runKey: string;
  /** The return this step sent or got back: its words, reason and time, from the server. */
  sentBack?: FlowView['returns'][number];
  /** True when the work came back to this step, so the card links to the step that sent it. */
  cameBack?: boolean;
  /** Set while the server's restart holds the step's agent. */
  restartedAt?: string;
  interruption?: VisitView['interruption'];
}): ReactElement {
  const { go } = useViewUrl();
  const cause = restartedAt
    ? restartWaitSentence(restartedAt, localTime)
    : interruption
      ? interruptionSentence(interruption, localTime)
      : null;
  const [title, ...rest] = (sentBack?.words ?? '').split(': ');
  const detail = rest.join(': ');
  return (
    <>
      {sentBack?.words ? (
        <Box
          sx={{
            mt: 2,
            px: 2,
            py: 1.5,
            border: 1,
            borderColor: 'divider',
            borderLeft: 3,
            borderLeftColor: 'error.main',
            borderRadius: 1,
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
            <Undo aria-hidden sx={{ fontSize: 18, color: 'error.main', alignSelf: 'center' }} />
            <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
            {sentBack.at ? (
              <Typography variant="caption" color="text.secondary">
                {localTime(sentBack.at)}
              </Typography>
            ) : null}
            {detail ? (
              <Typography variant="caption" color="text.secondary">
                {`· ${detail}`}
              </Typography>
            ) : null}
            {cameBack && SENDER_LINK[sentBack.from] ? (
              <Link
                component="button"
                type="button"
                onClick={() => go({ path: runPath(runKey, { step: sentBack.from }) })}
                sx={{ ml: 'auto', flexShrink: 0 }}
              >
                {`${SENDER_LINK[sentBack.from]} →`}
              </Link>
            ) : null}
          </Box>
          {sentBack.why ? (
            <Typography color="text.secondary" sx={{ mt: 1 }}>
              {sentBack.why}
            </Typography>
          ) : null}
        </Box>
      ) : null}
      {cause ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          {cause}
        </Typography>
      ) : null}
    </>
  );
}
