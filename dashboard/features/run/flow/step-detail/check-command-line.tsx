'use client';

import { useState } from 'react';
import type { ReactElement } from 'react';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import PlayCircleOutline from '@mui/icons-material/PlayCircleOutline';
import RestartAlt from '@mui/icons-material/RestartAlt';
import Schedule from '@mui/icons-material/Schedule';
import SkipNext from '@mui/icons-material/SkipNext';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Tooltip from '@mui/material/Tooltip';
import type { CheckCommandView, StepView } from '@contract/api';
import { DisclosureIcon } from '../../../../components/ui/disclosure-icon';
import { duration } from '../../../../lib/format/format';
import { statusColor } from '../../../../lib/appearance/theme';
import { usePhone } from '../../../../lib/appearance/use-phone';
import { useLiveBridge } from '../../../shell';
import { commandLabel, commandMs } from '../../check-commands';
import { CommandOutput } from './command-output';
import { CheckFiles } from './images/check-files';
import { CommandChart } from './step-chart';
import type { RunFilesView } from '@contract/documents/run-files';

const STATUS: Record<CheckCommandView['status'], { word: string; color: string; Icon: typeof Schedule }> = {
  waiting: { word: 'queued', color: 'text.secondary', Icon: Schedule },
  running: { word: 'running', color: statusColor('running'), Icon: PlayCircleOutline },
  passed: { word: 'passed', color: statusColor('done'), Icon: CheckCircleOutline },
  failed: { word: 'failed', color: statusColor('failed'), Icon: ErrorOutline },
  skipped: { word: 'skipped', color: statusColor('skipped'), Icon: SkipNext },
  interrupted: { word: 'interrupted by a server restart', color: statusColor('interrupted'), Icon: RestartAlt },
};

/** The latest line the server said of a waiting command (`waiting for a free check slot (2 ahead)`), else `queued`. */
function QueuedWord({ runKey, command }: { runKey: string; command: CheckCommandView }): ReactElement {
  const body = useLiveBridge(
    (snapshot) =>
      snapshot.logs.find((entry) => entry.key === runKey && entry.step === 'checks' && entry.command === command.index)
        ?.body,
  );
  return <>{body?.split('\n').findLast((line) => line.trim() !== '') ?? STATUS.waiting.word}</>;
}

/** A skipped command: muted from the start, one line. Its name stays whole; a long reason is cut at the end and shown whole in a tooltip held under it, never over the lines above. It does not open. */
function SkippedLine({ command, reason }: { command: CheckCommandView; reason: string | undefined }): ReactElement {
  const { Icon } = STATUS.skipped;
  const phone = usePhone();
  const words = reason ? `skipped · ${reason}` : 'skipped';
  const text = (
    <Box
      component="span"
      tabIndex={reason ? 0 : undefined}
      role={reason ? 'note' : undefined}
      sx={{
        outline: 'none',
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: 'text.disabled',
        ...(phone
          ? { flexBasis: '100%', pl: 7.75, textAlign: 'left', minHeight: 40, alignContent: 'center' }
          : { textAlign: 'right' }),
      }}
    >
      {words}
    </Box>
  );
  return (
    <Box
      component="li"
      sx={{
        listStyle: 'none',
        display: 'flex',
        flexWrap: phone ? 'wrap' : 'nowrap',
        alignItems: 'center',
        columnGap: 1.5,
        py: 0.5,
        fontSize: 13,
      }}
    >
      <Box aria-hidden sx={{ width: 20, flexShrink: 0 }} />
      <Icon aria-hidden sx={{ fontSize: 18, color: 'text.disabled' }} />
      <Box
        component="span"
        sx={{ fontFamily: 'var(--font-mono)', flexShrink: 0, whiteSpace: 'nowrap', color: 'text.disabled' }}
      >
        {commandLabel(command)}
      </Box>
      {reason ? (
        <Tooltip
          describeChild
          title={words}
          enterTouchDelay={0}
          placement="bottom"
          slotProps={{ popper: { modifiers: [{ name: 'flip', enabled: false }] } }}
        >
          {text}
        </Tooltip>
      ) : (
        text
      )}
    </Box>
  );
}

/** One command of a checks visit: a line that opens in place to the full command, its output and its chart. A failed one starts open. */
export function CheckCommandLine({
  runKey,
  files,
  command,
  visit,
  now,
  skipReason,
}: {
  runKey: string;
  files: RunFilesView;
  command: CheckCommandView;
  visit: StepView['visits'][number] | undefined;
  now: number;
  /** Why a skipped command was skipped, from its skip record. */
  skipReason?: string;
}): ReactElement {
  const [toggled, setToggled] = useState<boolean | null>(null);
  if (command.status === 'skipped') {
    return <SkippedLine command={command} reason={skipReason} />;
  }
  const open = toggled ?? command.status === 'failed';
  const ms = commandMs(command, now);
  const { word, color, Icon } = STATUS[command.status];
  return (
    <Box component="li" sx={{ listStyle: 'none' }}>
      <ButtonBase
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} ${commandLabel(command)}`}
        onClick={() => setToggled(!open)}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: 1.5, py: 0.5, textAlign: 'left', fontSize: 13 }}
      >
        <DisclosureIcon open={open} />
        <Icon aria-hidden sx={{ fontSize: 18, color }} />
        <Box component="span" sx={{ fontFamily: 'var(--font-mono)', flex: 1, minWidth: 0 }}>
          {commandLabel(command)}
        </Box>
        <Box component="span" sx={{ color }}>
          {command.status === 'waiting' ? <QueuedWord runKey={runKey} command={command} /> : word}
        </Box>
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {ms === null ? '' : duration(ms)}
        </Box>
        {command.status === 'failed' && command.exitCode !== null ? (
          <Box component="span" sx={{ color }}>
            exit {command.exitCode}
          </Box>
        ) : null}
      </ButtonBase>
      {open ? (
        <Box sx={{ ml: 3.5, mb: 1 }}>
          <Box sx={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'text.secondary', whiteSpace: 'pre-wrap' }}>
            {command.command}
          </Box>
          <CommandOutput runKey={runKey} command={command} />
          {visit ? (
            <CheckFiles
              files={files}
              runKey={runKey}
              attempt={visit.attempt}
              repo={command.repo}
              command={command.command}
            />
          ) : null}
          <CommandChart visit={visit} command={command} />
        </Box>
      ) : null}
    </Box>
  );
}
