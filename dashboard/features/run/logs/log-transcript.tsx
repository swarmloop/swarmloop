'use client';

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { Theme } from '@mui/material/styles';
import { pieces } from './log-pieces';
import type { LogMessage } from '@contract/readable-log/readable-log';

const WINDOW_HEIGHT = 360;

/**
 * The messages of a log and a note when its files were removed. A log read in parts has its own scrolling window:
 * `loadEarlier` is called when the person scrolls it to the top while `hasEarlier`, and the window keeps the message
 * it showed when the earlier ones arrive above it.
 */
export function LogTranscript({
  messages,
  hasEarlier = false,
  loadEarlier,
  filesRemoved = false,
}: {
  messages: LogMessage[];
  hasEarlier?: boolean;
  loadEarlier?: () => void;
  /** The run's old files were removed, and the full transcript with them. */
  filesRemoved?: boolean;
}): ReactNode {
  const scroller = useRef<HTMLDivElement>(null);
  const heightBefore = useRef<number | null>(null);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && heightBefore.current !== null) {
      node.scrollTop = node.scrollHeight - heightBefore.current;
      heightBefore.current = null;
    }
  }, [messages]);
  if (messages.length === 0 && !filesRemoved) {
    return null;
  }
  return (
    <Box
      ref={scroller}
      onScroll={(event) => {
        if (hasEarlier && loadEarlier && event.currentTarget.scrollTop === 0) {
          heightBefore.current = event.currentTarget.scrollHeight;
          loadEarlier();
        }
      }}
      sx={{ display: 'grid', gap: 1, ...(loadEarlier ? { maxHeight: WINDOW_HEIGHT, overflow: 'auto' } : {}) }}
    >
      {filesRemoved ? (
        <Typography variant="body2" color="text.secondary">
          The full transcript was removed with the run&apos;s old files.
        </Typography>
      ) : null}
      {messages.map((message, index) => (
        <Message key={`${message.type}-${index}`} message={message} />
      ))}
    </Box>
  );
}

const FOLDED_HEIGHT = 140;

function Message({ message }: { message: LogMessage }) {
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [tall, setTall] = useState(false);
  const code = message.code === 'shell' || message.code === 'json';
  useEffect(() => {
    const node = body.current;
    if (!node) {
      return;
    }
    setTall(node.scrollHeight > FOLDED_HEIGHT);
  }, [message.text]);
  return (
    <Box
      onClick={() => {
        if (!tall || window.getSelection()?.toString()) {
          return;
        }
        setOpen((value) => !value);
      }}
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        cursor: tall ? 'pointer' : 'default',
      }}
    >
      <Box
        sx={{
          px: 1.25,
          py: 0.4,
          bgcolor: (theme) => headerFill(message.type, theme),
          color: 'text.secondary',
          fontSize: 11,
          letterSpacing: '0.04em',
        }}
      >
        {message.type}
      </Box>
      <Box sx={{ position: 'relative' }}>
        <Box ref={body} sx={{ maxHeight: tall && !open ? FOLDED_HEIGHT : 'none', overflow: 'hidden' }}>
          {code ? (
            message.code === 'shell' ? (
              <ShellCode text={message.text} />
            ) : (
              <JsonCode text={message.text} />
            )
          ) : (
            <Prose text={message.text} />
          )}
        </Box>
        {tall && !open ? (
          <Box
            sx={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              height: 48,
              background: (theme) =>
                `linear-gradient(to bottom, transparent, ${theme.vars?.palette.background.paper ?? theme.palette.background.paper} 72%)`,
              pointerEvents: 'none',
            }}
          />
        ) : null}
      </Box>
      {tall ? (
        <Box
          sx={{
            px: 1.25,
            py: 0.6,
            textAlign: 'center',
            borderTop: 1,
            borderColor: 'divider',
            bgcolor: (theme) => headerFill('thinking', theme),
            color: 'secondary.main',
            fontSize: 11,
            letterSpacing: '0.06em',
          }}
        >
          {open ? 'less' : 'more'}
        </Box>
      ) : null}
    </Box>
  );
}

function Prose({ text }: { text: string }) {
  return (
    <Box sx={{ px: 1.25, py: 1, display: 'grid', gap: 1 }}>
      {pieces(text).map((piece, index) =>
        piece.lang ? (
          piece.lang === 'json' ? (
            <JsonCode key={index} text={piece.body} />
          ) : (
            <PlainCode key={index} text={piece.body} />
          )
        ) : (
          <Box key={index} sx={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>
            {piece.body}
          </Box>
        ),
      )}
    </Box>
  );
}

function ShellCode({ text }: { text: string }) {
  const [command, ...rest] = text.split('\n');
  const output = rest.join('\n');
  return (
    <Box component="pre" sx={codeSx}>
      <Box component="span" sx={{ color: 'text.primary' }}>
        {command}
      </Box>
      {output ? <Box component="span" sx={{ color: 'text.secondary' }}>{`\n${output}`}</Box> : null}
    </Box>
  );
}

function PlainCode({ text }: { text: string }) {
  return (
    <Box component="pre" sx={codeSx}>
      {text}
    </Box>
  );
}

function JsonCode({ text }: { text: string }) {
  return (
    <Box component="pre" sx={codeSx}>
      {jsonTokens(text)}
    </Box>
  );
}

function jsonTokens(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]|\s+|[^\s"{}[\],:]+/g;
  const parts = text.match(pattern) ?? [text];
  parts.forEach((part, index) => {
    const next = parts.slice(index + 1).find((item) => item.trim() !== '');
    const key = part.startsWith('"') && next === ':';
    const color = key
      ? 'secondary.main'
      : part.startsWith('"')
        ? 'primary.main'
        : /^-?\d/.test(part)
          ? 'warning.main'
          : /^[{}[\],:]$/.test(part)
            ? 'text.secondary'
            : 'text.primary';
    nodes.push(
      <Box key={index} component="span" sx={{ color }}>
        {part}
      </Box>,
    );
  });
  return nodes;
}

function headerFill(type: string, theme: Theme): string {
  const palette = theme.vars?.palette;
  if (type === 'thinking') {
    return `rgba(${palette?.secondary.mainChannel} / 0.18)`;
  }
  if (type === 'assistant' || type === 'result') {
    return `rgba(${palette?.primary.mainChannel} / 0.18)`;
  }
  if (type === 'status') {
    return `rgba(${palette?.error.mainChannel} / 0.18)`;
  }
  if (type === 'connection' || type === 'retry') {
    return `rgba(${palette?.info.mainChannel} / 0.18)`;
  }
  return `rgba(${palette?.text.primaryChannel} / 0.06)`;
}

const codeSx = {
  m: 0,
  px: 1.25,
  py: 1,
  bgcolor: 'divider',
  color: 'text.primary',
  fontFamily: 'var(--font-mono)',
  fontSize: 12,
  lineHeight: 1.55,
  whiteSpace: 'pre-wrap',
  overflow: 'auto',
};
