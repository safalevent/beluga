import path from 'node:path';

/**
 * What an agent's shell command does with Docker, read from its text: what it can make, the names it
 * gives, and the containers and ports it names. A guess from words: docker-watch.ts only counts what it
 * says can be made against what Docker then really made while the command ran.
 */
export interface DockerCommand {
  /** The kinds of thing it can make. Empty: it makes nothing. */
  readonly makes: ReadonlySet<DockerKind>;
  /** Names it gives with --name (unset: it doesn't say). */
  readonly named: readonly string[];
  /** It starts a stack that may be there already (compose up, supabase start). */
  readonly stack: boolean;
  /** Every other word after docker or podman: container names and ids are among them. */
  readonly words: ReadonlySet<string>;
  /** Ports of this computer it talks to (localhost:5432). */
  readonly ports: readonly number[];
}

export type DockerKind = 'container' | 'volume' | 'network' | 'image';

const ANY: readonly DockerKind[] = ['container', 'volume', 'network', 'image'];
const PARTS = /&&|\|\||[;|\n]|&(?!>)/;
const WRAPPERS = new Set(['sudo', 'env', 'time', 'nohup', 'exec', 'command', 'npx', 'pnpm', 'bunx', 'yarn', 'dlx', 'bun', 'x']);
/** docker's own flags that take a value, before the subcommand. */
const VALUED = new Set(['-H', '--host', '--context', '-c', '--config', '-l', '--log-level', '-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory', '--workdir']);
/** Only these name a container that is there already as a use of it (`docker ps` or `docker rm` is none). */
const TOUCHES = new Set(['exec', 'start', 'restart', 'cp', 'attach', 'logs', 'port', 'commit']);

const wordsOf = (part: string): string[] => (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ''));

/** Undefined: nothing of Docker in it. */
export function dockerCommand(command: string): DockerCommand | undefined {
  const makes = new Set<DockerKind>();
  const named: string[] = [];
  const words = new Set<string>();
  let stack = false;
  for (const part of command.split(PARTS)) {
    const w = wordsOf(part);
    while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]!) || WRAPPERS.has(w[0]!) || w[0] === '-y')) w.shift();
    const program = path.basename(w[0] ?? '');
    const rest = w.slice(1);
    if (program === 'supabase') {
      // `supabase db start` too; anything else of its talks to the stack that is there.
      if (rest.includes('start')) for (const k of ANY) makes.add(k);
      if (rest.some((r) => ['start', 'db', 'status', 'migration', 'functions', 'test'].includes(r))) stack = true;
      continue;
    }
    if (program !== 'docker' && program !== 'podman' && program !== 'docker-compose') continue;
    let i = 0;
    const flags = (): void => {
      while (rest[i]?.startsWith('-')) i += VALUED.has(rest[i]!) ? 2 : 1;
    };
    flags();
    let verb = rest[i];
    if (program === 'docker-compose' || verb === 'compose') {
      if (verb === 'compose' && program !== 'docker-compose') i++;
      flags();
      verb = rest[i];
      if (['up', 'create', 'run', 'start', 'watch'].includes(verb ?? '')) for (const k of ANY) makes.add(k);
      if (verb === 'build' || verb === 'pull') makes.add('image');
      if (['up', 'create', 'run', 'start', 'exec', 'restart', 'watch', 'logs'].includes(verb ?? '')) stack = true;
      continue;
    }
    if (verb === 'container') verb = rest[++i];
    if (verb === 'run' || verb === 'create') {
      for (const k of ['container', 'volume', 'image'] as const) makes.add(k);
      const at = rest.findIndex((r) => r === '--name' || r.startsWith('--name='));
      const name = at < 0 ? undefined : rest[at]!.includes('=') ? rest[at]!.slice('--name='.length) : rest[at + 1];
      if (name) named.push(name);
    } else if (verb === 'build' || verb === 'buildx' || verb === 'pull' || verb === 'load' || verb === 'tag' || verb === 'import') makes.add('image');
    else if ((verb === 'volume' || verb === 'network') && rest[i + 1] === 'create') makes.add(verb);
    if (TOUCHES.has(verb ?? '')) for (const r of rest.slice(i + 1)) if (!r.startsWith('-')) words.add(r.split(':')[0]!);
  }
  const ports = [...new Set([...command.matchAll(/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/g)].map((m) => Number(m[1])))];
  if (!makes.size && !stack && !words.size && !ports.length) return undefined;
  return { makes, named, stack, words, ports };
}
