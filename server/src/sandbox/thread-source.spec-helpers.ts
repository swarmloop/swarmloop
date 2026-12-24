import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

const scripts = new Map<string, string>();

/** The script of a thread: the sources of its folder compiled once per folder and entry for every thread of the spec, and its entry. */
export function threadScriptFromSource(folder: string, entry: string): string {
  const key = join(folder, entry);
  const kept = scripts.get(key);
  if (kept) return kept;
  const compiled: Record<string, string> = {};
  for (const name of readdirSync(folder).filter((file) => file.endsWith('.ts') && !file.includes('.spec'))) {
    const path = join(folder, name);
    compiled[path] = transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
  }
  const script = [
    `const compiled = ${JSON.stringify(compiled)};`,
    `require.extensions['.ts'] = (module, filename) => module._compile(compiled[filename], filename);`,
    `require(${JSON.stringify(key)});`,
  ].join('\n');
  scripts.set(key, script);
  return script;
}
