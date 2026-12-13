'use client';

import type { ReactElement } from 'react';
import { useState } from 'react';
import Alert from '@mui/material/Alert';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import type { SettingsView } from '@contract/views/settings';
import { saveRetention } from '../../lib/endpoints/endpoints';

type Days = SettingsView['retention']['days'];

const CHOICES: { label: string; days: Days }[] = [
  { label: '3 days', days: 3 },
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: 'Never', days: null },
];

const valueOf = (days: Days): string => String(days ?? 'never');

/** How long a finished run keeps its files. An admin changes it; another person sees it read only. */
export function RetentionSetting({ retention }: { retention: SettingsView['retention'] }): ReactElement {
  const [days, setDays] = useState<Days>(retention.days);
  const [error, setError] = useState<string | null>(null);

  async function choose(value: string): Promise<void> {
    const next = CHOICES.find((choice) => valueOf(choice.days) === value)?.days ?? null;
    setError(null);
    try {
      setDays((await saveRetention(next)).retention.days);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'the retention could not be saved');
    }
  }

  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>
        Retention
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        After this time a finished run loses its files, logs and transcripts, and an old ended command is removed. The
        run, its documents and its figures stay. When the disk runs low, the oldest finished runs are cleaned sooner,
        unless this is Never.
      </Typography>
      <Select
        size="small"
        value={valueOf(days)}
        disabled={!retention.canChange}
        onChange={(event) => void choose(event.target.value)}
        slotProps={{ input: { 'aria-label': 'Keep finished runs for' } }}
      >
        {CHOICES.map((choice) => (
          <MenuItem key={valueOf(choice.days)} value={valueOf(choice.days)}>
            {choice.label}
          </MenuItem>
        ))}
      </Select>
      {retention.canChange ? null : (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          Only an admin can change this.
        </Typography>
      )}
      {error ? (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      ) : null}
    </Paper>
  );
}
