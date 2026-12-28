import { describe, expect, it } from 'vitest';
import { commandFacts } from '../src/telemetry/command.js';

/** The command-family rule (AOBS-4): which command a shell line is about, worked out on this computer. */
describe('the command a shell line is about', () => {
  const primary = (line: string): string | undefined => {
    const f = commandFacts(line);
    return f ? [f.command, f.subcommand].filter(Boolean).join(' ') : undefined;
  };

  it('a plain command is itself, with its subcommand where the tool has them', () => {
    expect(primary('ls -la')).toBe('ls');
    expect(primary('git status --short')).toBe('git status');
    expect(primary('git -C /repo -c core.pager=cat log --oneline')).toBe('git log');
    expect(primary('gh pr create --draft --title "x"')).toBe('gh pr create');
    expect(primary('npm run typecheck')).toBe('npm run typecheck');
    expect(primary('docker compose up -d')).toBe('docker compose up');
    expect(primary('kubectl get pods -n prod')).toBe('kubectl get');
    expect(primary('npx vitest run tests/a.test.ts')).toBe('vitest');
  });

  it('wrappers are unwrapped: timeout, env, xargs, npx, bunx, uv run, sudo', () => {
    expect(primary('timeout 30 npm test')).toBe('npm test');
    expect(primary('timeout -s KILL 5m curl https://example.com')).toBe('curl');
    expect(primary('env NODE_ENV=test node x.js')).toBe('node');
    expect(primary('find . -name "*.ts" | xargs -n 10 grep TODO')).toBe('find');
    expect(primary('xargs -I {} rm {}')).toBe('rm');
    expect(primary('npx --yes prettier --check .')).toBe('prettier');
    expect(primary('bunx tsc')).toBe('tsc');
    expect(primary('uv run --with rich pytest')).toBe('pytest');
    expect(primary('sudo -n systemctl restart x')).toBe('systemctl');
  });

  it('quotes, substitutions and here-documents are not split', () => {
    expect(primary('echo "a && rm -rf /" ')).toBe('echo');
    expect(primary("git commit -m 'one; two | three'")).toBe('git commit');
    expect(primary('git commit -m "$(cat <<\'EOF\'\nfirst line; second && third\nrm -rf x\nEOF\n)"')).toBe('git commit');
    expect(commandFacts('cat > f.txt <<EOF\nrm -rf /\nEOF\nls')?.commands).toEqual(['cat', 'ls']);
    expect(primary('echo $(git rev-parse HEAD | cut -c1-7)')).toBe('echo');
  });

  it('never gives a name that is not a plain program name (a variable, a masked value, a secret)', () => {
    expect(primary('$CMD --flag')).toBe('other');
    expect(primary('[redacted] --flag')).toBe('other');
    expect(primary('git sk-ant-abcdefghijklmnopqrstuvwxyz0123456789')).toBe('git');
    expect(primary('')).toBeUndefined();
    expect(primary('   \n ')).toBeUndefined();
  });

  // Ratel B4: "Bash:ls" from the lines of a here-document.
  it('a here-document body is never read as commands, however it is opened', () => {
    expect(commandFacts('cat <<\\EOF > x\nls -la\nEOF')?.commands).toEqual(['cat']);
    expect(commandFacts('cat <<-"END" >> notes.md\n\tls the files; done\n\tEND\ngit add notes.md')?.commands).toEqual(['cat', 'git']);
    expect(commandFacts('msg=$(cat <<EOF\nls (it\'s here)\nEOF\n)\ngit commit -m "$msg"')?.commands).toEqual(['git']);
  });
});
