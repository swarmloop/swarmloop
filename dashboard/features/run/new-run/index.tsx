'use client';

import { type ReactElement, useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { Composer } from '../../../components/composer/composer';
import { createRun, listProjects, setRunProjects, ticketKeys } from '../../../lib/endpoints/endpoints';
import { mergeNames } from '../../../lib/format/names';
import { useFullScreenDialog } from '../../../lib/appearance/use-phone';
import type { PhaseName } from '@contract/steps/steps';
import { PHASES } from '@contract/steps/steps';
import type { AttachmentRef } from '@contract/documents/attachments';
import type { CreateRunBody, ProjectsView, RemoteEntry } from '@contract/api';
import { isTaken, type CommandTaken } from '@contract/commands/command';
import { useTakenCommands } from '../../shell';
import { PhasePicker } from './phase-picker';
import { ProjectPicker } from './project-picker';
import { useRemoteList } from './use-remote-list';

export { ProjectPicker, useRemoteList };

export const PREVIEW_DELAY_MS = 300;
const DEFAULT_PHASES: PhaseName[] = [...PHASES];

export function NewRunDialog({
  open,
  onClose,
  onCreated,
  title = 'New run',
  action = 'Start',
  selected,
  locked,
  lockedProjects,
  runKey,
  onProjects,
  onSubmit,
  initialPrompt = '',
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (key: string) => void;
  title?: string;
  action?: string;
  selected?: PhaseName[];
  locked?: PhaseName[];
  lockedProjects?: string[];
  runKey?: string;
  onProjects?: (projects: string[]) => void;
  onSubmit?: (prompt: string, phases: PhaseName[], attachments?: string[]) => Promise<'hold' | void>;
  /** Text the prompt starts with, for a follow-up run. */
  initialPrompt?: string;
}): ReactElement {
  const fullScreen = useFullScreenDialog();
  const [sendTarget, setSendTarget] = useState<HTMLElement | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [sent, setSent] = useState(0);
  const [picked, setPicked] = useState<PhaseName[]>(selected ?? DEFAULT_PHASES);
  const [available, setAvailable] = useState<string[]>(lockedProjects ?? []);
  const [pickedProjects, setPickedProjects] = useState<string[]>(lockedProjects ?? []);
  const { remote, error: remoteError, reload, refresh } = useRemoteList(open);
  const [note, setNote] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { ended } = useTakenCommands();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keys, setKeys] = useState<string[]>([]);
  const kept = useRef<string[]>(lockedProjects ?? []);
  const frozen: PhaseName[] = locked ?? ['planning'];
  const chosen = PHASES.filter((phase) => phase === 'planning' || picked.includes(phase));
  const frozenProjects = lockedProjects !== undefined;
  const needProjects = !frozenProjects && pickedProjects.length === 0;
  const projectOptions = frozenProjects ? mergeNames(available, pickedProjects) : available;

  useEffect(() => {
    if (!open) {
      return;
    }
    if (!frozenProjects) {
      listProjects()
        .then((body) => {
          setAvailable(body.projects);
          setPickedProjects([]);
        })
        .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'projects failed'));
      return;
    }
    listProjects()
      .then((body) => setAvailable(body.projects))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'projects failed'));
  }, [open, frozenProjects]);

  useEffect(() => {
    if (!open || lockedProjects === undefined) {
      return;
    }
    const next = mergeNames(kept.current, lockedProjects);
    if (next.length === kept.current.length) {
      return;
    }
    kept.current = next;
    setPickedProjects(next);
  }, [open, lockedProjects]);

  useEffect(() => {
    const text = prompt.trim();
    if (!open || !text) {
      setKeys([]);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      ticketKeys({ prompt: text, key: runKey })
        .then((body) => current && setKeys(body.keys))
        .catch(() => current && setKeys([]));
    }, PREVIEW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, prompt, runKey]);

  /** An add-project the server took is at work: the next name waits for its end, which holds the projects and whether they are mounted. */
  const settled = (answer: ProjectsView | CommandTaken): Promise<ProjectsView> => {
    if (!isTaken(answer)) {
      return Promise.resolve(answer);
    }
    setNotice('Adding the project is at work; this dialog shows its result.');
    return ended<ProjectsView>(answer).finally(() => setNotice(null));
  };

  const changeProjects = (value: string[]): void => {
    if (!frozenProjects) {
      setPickedProjects(value);
      return;
    }
    if (busy || kept.current.some((name) => !value.includes(name))) {
      return;
    }
    const added = value.filter((name) => !kept.current.includes(name));
    if (added.length === 0 || !runKey) {
      if (added.length > 0) {
        setError('project failed');
      }
      return;
    }
    const key = runKey;
    const base = kept.current;
    setBusy(true);
    setError(null);
    void postProjects(key, base, added, settled)
      .then((posted) => {
        if (posted.note) {
          setNote(posted.note);
        }
        if (posted.error) {
          setError(posted.error);
        }
        const next = mergeNames(kept.current, posted.projects);
        kept.current = next;
        setPickedProjects(next);
        if (posted.told) {
          onProjects?.(posted.told);
        }
      })
      .finally(() => setBusy(false));
  };

  const created = (entry: RemoteEntry): void => {
    setAvailable((current) => mergeNames(current, [entry.name]));
    changeProjects(mergeNames(frozenProjects ? kept.current : pickedProjects, [entry.name]));
  };

  const submit = (typed: string, files: AttachmentRef[]): void => {
    const text = typed.trim();
    const attachments = files.map((file) => file.id);
    if (!text || needProjects || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    const done = (created?: string): void => {
      setPrompt('');
      setSent((count) => count + 1);
      setPicked(selected ?? DEFAULT_PHASES);
      setPickedProjects(lockedProjects ?? []);
      if (created && onCreated) {
        onCreated(created);
      }
    };
    const request = onSubmit
      ? (attachments.length > 0 ? onSubmit(text, chosen, attachments) : onSubmit(text, chosen)).then((held) => {
          if (held !== 'hold') {
            done();
            onClose();
          }
        })
      : createRun({
          prompt: text,
          phases: chosen,
          projects: pickedProjects,
          ...(attachments.length > 0 ? { attachments } : {}),
        } satisfies CreateRunBody).then((body) => done(body.key));
    request
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'run failed'))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={fullScreen}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, '&&': { pt: 2.5 } }}>
        <Composer
          key={sent}
          autoFocus
          label="Prompt"
          value={prompt}
          onChange={setPrompt}
          onSend={submit}
          sendLabel={action}
          disabled={busy || needProjects}
          minRows={6}
          sendTarget={fullScreen ? sendTarget : undefined}
        />
        {prompt.trim() ? (
          <Typography variant="body2" color="text.secondary">
            {keys.length > 0 ? `Jira: ${keys.join(', ')}` : 'no Jira tickets'}
          </Typography>
        ) : null}
        <PhasePicker picked={picked} frozen={frozen} setPicked={setPicked} />
        <ProjectPicker
          frozenProjects={frozenProjects}
          projectOptions={projectOptions}
          pickedProjects={pickedProjects}
          onChange={changeProjects}
          remote={remote}
          remoteError={remoteError}
          onRefresh={refresh}
          onRemoteLost={reload}
          onCreated={created}
        />
        {note ? <Typography variant="body2">{note}</Typography> : null}
        {notice ? <Typography variant="body2">{notice}</Typography> : null}
        {error ? (
          <Typography color="error" variant="body2">
            {error}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: fullScreen ? 'wrap' : undefined }}>
        <Button onClick={onClose}>Cancel</Button>
        {fullScreen ? <span ref={setSendTarget} /> : null}
      </DialogActions>
    </Dialog>
  );
}

async function postProjects(
  runKey: string,
  base: readonly string[],
  names: readonly string[],
  settled: (answer: ProjectsView | CommandTaken) => Promise<ProjectsView>,
): Promise<{ projects: string[]; note: string | null; error: string | null; told: string[] | null }> {
  let projects = [...base];
  const notes: string[] = [];
  let told: string[] | null = null;
  for (const name of names) {
    try {
      const body = await settled(await setRunProjects(runKey, name));
      projects = mergeNames(projects, body.projects);
      told = body.projects;
      notes.push(body.applied ? `${name} is mounted.` : `${name} will be mounted on the next step.`);
    } catch (cause: unknown) {
      return {
        projects,
        note: notes.length > 0 ? notes.join(' ') : null,
        error: cause instanceof Error ? cause.message : 'project failed',
        told,
      };
    }
  }
  return { projects, note: notes.join(' '), error: null, told };
}
