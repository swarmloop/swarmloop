'use client';

import type { ReactElement } from 'react';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import type { SettingsBody } from '@contract/api';
import { DEFAULT_LANGUAGE, LANGUAGES } from '@contract/views/agent/languages';

/** The language the person's agents write in, one choice. English when nothing is saved. */
export function LanguageSetting({
  draft,
  onChange,
}: {
  draft: SettingsBody;
  onChange: (draft: SettingsBody) => void;
}): ReactElement {
  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>
        Language
      </Typography>
      <Select
        size="small"
        value={draft.language ?? DEFAULT_LANGUAGE}
        onChange={(event) => onChange({ ...draft, language: event.target.value })}
        slotProps={{ input: { 'aria-label': 'Language agents write in' } }}
        sx={{ minHeight: { xs: 40, md: 'auto' } }}
      >
        {LANGUAGES.map((language) => (
          <MenuItem key={language.code} value={language.code} sx={{ minHeight: { xs: 40, md: 'auto' } }}>
            {language.own}
          </MenuItem>
        ))}
      </Select>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Agents answer in this language. Code, commit messages and every file in a repository stay in English.
      </Typography>
    </Paper>
  );
}
