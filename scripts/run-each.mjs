// Runs each shell command it is given, in turn. A group of checks runs every member and fails when any one does.
// Each command's output streams as it runs; a failing group ends with each failed command's own last lines, then the failed names.
// Usage: node scripts/run-each.mjs <command>...
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:os';

// The server keeps the last 80 lines and 6000 characters of a check's output (environment/project/run-shell.ts), so the
// report at the end of a failing group must fit in them.
const MAX_LINES = 80;
const MAX_CHARS = 6000;
// The room a report's heading of one failed command takes beyond the command's own text.
const HEADING_CHARS = 160;
const MEMORY_KILL = 137;

// The status a command ended with: its exit code, or 128 plus the number of the signal that ended it.
function statusOf({ status, signal }) {
  return status ?? 128 + (constants.signals[signal] ?? 0);
}

// The server reruns a command that the memory cap killed, so a later kill must reach it as 137.
function memoryKilled({ status, signal }) {
  return status === MEMORY_KILL || signal === 'SIGKILL';
}

// The last lines of one command's output, as they arrive.
class OutputTail {
  lines = [];
  total = 0;
  partial = '';

  add(text) {
    const parts = (this.partial + text).split('\n');
    this.partial = parts.pop();
    for (const line of parts) this.push(line);
  }

  end() {
    if (this.partial !== '') this.push(this.partial);
    this.partial = '';
  }

  push(line) {
    this.total += 1;
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.shift();
  }
}

// Runs one command through the shell with its error output merged into its output, which streams here as it comes.
async function runCommand(command) {
  console.log(`$ ${command}`);
  const child = spawn(`( ${command} ) 2>&1`, { shell: true, stdio: ['inherit', 'pipe', 'inherit'] });
  const tail = new OutputTail();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text) => {
    process.stdout.write(text);
    tail.add(text);
  });
  const [status, signal] = await once(child, 'close');
  tail.end();
  return { command, status: statusOf({ status, signal }), killed: memoryKilled({ status, signal }), tail };
}

// The last lines of a command that fit in its share of the report: at most maxLines lines and maxChars characters.
// A last line too long for its share is cut to its end, and cut says so.
function lastLinesOf(tail, maxLines, maxChars) {
  const kept = [];
  let chars = 0;
  for (const line of [...tail.lines].reverse()) {
    if (kept.length === maxLines || chars + line.length + 1 > maxChars) break;
    kept.unshift(line);
    chars += line.length + 1;
  }
  if (kept.length > 0 || maxLines === 0 || maxChars === 0 || tail.lines.length === 0)
    return { lines: kept, cut: false };
  return { lines: [tail.lines.at(-1).slice(-maxChars)], cut: true };
}

// The report of the failed commands: each one's last lines with what is left out, then the names of the failed commands.
function reportOf(failures, total) {
  const names = failures.map(({ command }) => `failed: ${command}`);
  const reserved =
    names.reduce((sum, name) => sum + name.length + 1, 0) +
    failures.reduce((sum, { command }) => sum + command.length + HEADING_CHARS, 0);
  const share = failures.length;
  const maxLines = Math.max(0, Math.floor((MAX_LINES - 1 - 2 * share) / share));
  const maxChars = Math.max(0, Math.floor((MAX_CHARS - reserved) / share));
  const blocks = failures.flatMap(({ command, tail }) => {
    const { lines, cut } = lastLinesOf(tail, maxLines, maxChars);
    const notes = [`${lines.length} of ${tail.total} lines`];
    if (tail.total > lines.length) notes.push(`${tail.total - lines.length} lines left out; the whole output is above`);
    if (cut) notes.push(`the last line is cut to its last ${maxChars} characters`);
    return [`== output of ${command} (${notes.join(', ')}) ==`, ...lines];
  });
  return [...blocks, `${failures.length} of ${total} commands failed:`, ...names].join('\n');
}

const commands = process.argv.slice(2);
const results = [];
for (const command of commands) results.push(await runCommand(command));

const failures = results.filter(({ status }) => status !== 0);
if (failures.length > 0) {
  console.error(reportOf(failures, commands.length));
  const killed = failures.some(({ killed }) => killed);
  process.exitCode = killed ? MEMORY_KILL : failures[0].status;
}
