'use client';

import { useState } from 'react';
import type { ReactElement } from 'react';
import Search from '@mui/icons-material/Search';
import Box from '@mui/material/Box';
import InputAdornment from '@mui/material/InputAdornment';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { localDay } from '../../../lib/format/format';
import { FilterSelect } from './filter-select';
import type { RunsView, RunsWords } from './view-words';

const OUTCOMES = ['merged', 'closed', 'skipped', 'failed'] as const;
const ANY = '';
const RANGE = 'range';
const PRESETS = [
  { value: 'today', label: 'Today', days: 0 },
  { value: '7', label: 'Last 7 days', days: 6 },
  { value: '30', label: 'Last 30 days', days: 29 },
] as const;
const CONTROL_SX = { minWidth: { xs: '100%', sm: 160 }, flex: { xs: '1 1 100%', sm: '0 1 auto' } };
const TOUCH = { '& .MuiInputBase-root': { minHeight: { xs: 40, md: 'auto' } } };

/** A local day as `YYYY-MM-DD`, `daysBack` days before `now`. */
function dayWord(now: number, daysBack: number): string {
  const at = new Date(now);
  at.setDate(at.getDate() - daysBack);
  return localDay(at);
}

function presetWord(days: number, now: number): string {
  return `${dayWord(now, days)}..`;
}

/** Which choice of Ended the words name: a preset when they say exactly its range, else a range of two days. */
function endedChoice(ended: RunsView['ended'], now: number): string {
  if (ended === null) return ANY;
  const preset = PRESETS.find((one) => presetWord(one.days, now) === `${ended.from}..${ended.to}`);
  return preset?.value ?? RANGE;
}

/** The words of a choice of Ended, as its option reads. */
function endedWords(choice: string): string {
  if (choice === ANY) return 'Any time';
  return choice === RANGE ? 'A range' : (PRESETS.find((one) => one.value === choice)?.label ?? '');
}

function EndedControl({
  ended,
  now,
  onChange,
}: {
  ended: RunsView['ended'];
  now: number;
  onChange: (words: RunsWords) => void;
}): ReactElement {
  const [custom, setCustom] = useState(false);
  const choice = custom ? RANGE : endedChoice(ended, now);
  const write = (from: string, to: string): void =>
    onChange({ ended: from === '' && to === '' ? null : `${from}..${to}` });
  const pick = (value: string): void => {
    setCustom(value === RANGE);
    const preset = PRESETS.find((one) => one.value === value);
    onChange({ ended: preset ? presetWord(preset.days, now) : null });
  };
  return (
    <>
      <FilterSelect label="Ended" value={choice} chosen={endedWords(choice)} onChange={pick}>
        <MenuItem value={ANY}>Any time</MenuItem>
        {PRESETS.map((one) => (
          <MenuItem key={one.value} value={one.value}>
            {one.label}
          </MenuItem>
        ))}
        <MenuItem value={RANGE}>A range</MenuItem>
      </FilterSelect>
      {choice === RANGE ? (
        <>
          <TextField
            size="small"
            type="date"
            label="Ended from"
            value={ended?.from ?? ''}
            onChange={(e) => write(e.target.value, ended?.to ?? '')}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ ...CONTROL_SX, ...TOUCH }}
          />
          <TextField
            size="small"
            type="date"
            label="Ended to"
            value={ended?.to ?? ''}
            onChange={(e) => write(ended?.from ?? '', e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ ...CONTROL_SX, ...TOUCH }}
          />
        </>
      ) : null}
    </>
  );
}

/** The search over title, key and task and the three filters; each writes its word, and the bar wraps at phone width. */
export function FilterBar({
  view,
  backlogs,
  now,
  onChange,
}: {
  view: RunsView;
  /** The names of the backlogs the Backlog filter offers. */
  backlogs: string[];
  now: number;
  onChange: (words: RunsWords) => void;
}): ReactElement {
  const [text, setText] = useState(view.q);
  const [seen, setSeen] = useState(view.q);
  if (seen !== view.q) {
    setSeen(view.q);
    setText(view.q);
  }
  const commit = (value: string): void => {
    if (value !== view.q) onChange({ filter: value === '' ? null : value });
  };
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25, alignItems: 'center' }}>
      <TextField
        size="small"
        placeholder="Title, key or task"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit(text);
        }}
        onBlur={() => commit(text)}
        slotProps={{
          htmlInput: { 'aria-label': 'Title, key or task' },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <Search fontSize="small" aria-hidden />
              </InputAdornment>
            ),
          },
        }}
        sx={{ flex: '1 1 240px', '& .MuiInputBase-root': { fontSize: 14, minHeight: { xs: 40, md: 'auto' } } }}
      />
      <FilterSelect
        label="Backlog"
        value={view.backlog}
        chosen={view.backlog === ANY ? 'All' : view.backlog}
        onChange={(value) => onChange({ backlog: value || null })}
      >
        <MenuItem value={ANY}>All</MenuItem>
        {backlogs.map((name) => (
          <MenuItem key={name} value={name}>
            {name}
          </MenuItem>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Outcome"
        value={view.outcome ?? ANY}
        chosen={view.outcome ?? 'Any'}
        onChange={(value) => onChange({ outcome: value || null })}
      >
        <MenuItem value={ANY}>Any</MenuItem>
        {OUTCOMES.map((outcome) => (
          <MenuItem key={outcome} value={outcome}>
            {outcome}
          </MenuItem>
        ))}
      </FilterSelect>
      <EndedControl ended={view.ended} now={now} onChange={onChange} />
    </Box>
  );
}
