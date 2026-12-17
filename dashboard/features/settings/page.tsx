'use client';

import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Typography from '@mui/material/Typography';
import type { SettingsBody } from '@contract/api';
import type { SettingsView } from '@contract/views/settings';
import { ConnectionsPage } from '../connections';
import { Placeholders } from '../stats';
import { getSettings, saveSettings } from '../../lib/endpoints/endpoints';
import { usePhone } from '../../lib/appearance/use-phone';
import { settingsPath, settingsSectionOf } from '../../lib/view-paths';
import { useViewUrl } from '../../lib/view-url';
import { AgentsSection } from './agents-section';
import { LanguageSetting } from './language-setting';
import { PaidUseSetting } from './paid-use-setting';
import { ApiTokensSection } from './api-tokens-section';
import { ServerSection } from './server-section';

const SECTIONS = [
  { label: 'Agents', slug: 'agents' },
  { label: 'Connections', slug: 'connections' },
  { label: 'API tokens', slug: 'api-tokens' },
  { label: 'Server', slug: 'server' },
] as const;

const reason = (cause: unknown, fallback: string): string => (cause instanceof Error ? cause.message : fallback);

/** Sections in a left list: the person's agents, Connections, API tokens and the env-only Server settings. */
export function SettingsPage(): ReactElement {
  const phone = usePhone();
  const { pathname, go } = useViewUrl();
  const slug = settingsSectionOf(pathname);
  const section = SECTIONS.find((entry) => entry.slug === slug)?.label ?? 'Agents';
  const [view, setView] = useState<SettingsView | null>(null);
  const [draft, setDraft] = useState<SettingsBody>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    getSettings().then(
      (loaded) => {
        setView(loaded);
        setDraft(loaded.settings);
      },
      (cause: unknown) => setError(reason(cause, 'settings could not be read')),
    );
  }, []);

  function edit(next: SettingsBody): void {
    setDraft(next);
    setSaved(false);
  }

  async function save(): Promise<void> {
    setError(null);
    setSaved(false);
    try {
      const next = await saveSettings(draft);
      setView(next);
      setDraft(next.settings);
      setSaved(true);
    } catch (cause: unknown) {
      setError(reason(cause, 'settings could not be saved'));
    }
  }

  return (
    <Box>
      <Typography variant="h4" component="h1" sx={{ mb: 2 }}>
        Settings
      </Typography>
      <Box
        data-testid="settings-layout"
        sx={{
          display: 'flex',
          flexDirection: phone ? 'column' : 'row',
          gap: 4,
          alignItems: phone ? 'stretch' : 'flex-start',
        }}
      >
        <List component="nav" aria-label="settings sections" sx={{ width: phone ? '100%' : 200, flexShrink: 0 }}>
          {SECTIONS.map((entry) => (
            <ListItemButton
              key={entry.slug}
              selected={entry.label === section}
              onClick={() => go({ path: settingsPath(entry.slug) })}
            >
              <ListItemText primary={entry.label} />
            </ListItemButton>
          ))}
        </List>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {section === 'Connections' ? <ConnectionsPage /> : null}
          {section === 'API tokens' ? <ApiTokensSection /> : null}
          {section === 'Server' && view ? <ServerSection settings={view.server} retention={view.retention} /> : null}
          {section === 'Server' && !view && !error ? (
            <Placeholders count={6} height={40} testId="server-placeholder" grid={false} />
          ) : null}
          {section === 'Agents' && !view && !error ? (
            <Placeholders count={3} height={120} testId="agents-placeholder" grid={false} />
          ) : null}
          {section === 'Agents' && view ? (
            <>
              <AgentsSection view={view} draft={draft} onChange={edit} />
              <LanguageSetting draft={draft} onChange={edit} />
              <PaidUseSetting view={view} draft={draft} onChange={edit} />
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 3 }}>
                <Button variant="contained" onClick={() => void save()}>
                  Save
                </Button>
                {saved ? (
                  <Typography role="status" variant="body2" color="text.secondary">
                    Saved
                  </Typography>
                ) : null}
              </Box>
            </>
          ) : null}
          {error ? (
            <Alert severity="error" sx={{ mt: 2 }}>
              {error}
            </Alert>
          ) : null}
        </Box>
      </Box>
    </Box>
  );
}
