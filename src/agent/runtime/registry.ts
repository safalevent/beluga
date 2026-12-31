import { claudeRuntime } from './claude/index.js';
import { claudeSignInCommand, claudeStatus } from './claude/status.js';
import { settingsArgs } from './claude/settings-over.js';
import { codexRuntime } from './codex/index.js';
import { AT_OPENAI, findCodex } from './codex/app-server.js';
import { openCodeRuntime } from './opencode/index.js';
import { findOpenCode } from './opencode/connection.js';
import { copilotRuntime } from './copilot/index.js';
import { findCopilot } from './copilot/connection.js';
import { antigravityRuntime } from './antigravity/index.js';
import { acpAgents } from './acp/agents.js';
import { findAcpCommand } from './acp/connection.js';
import { builtinAcpAgent } from './acp/catalog.js';
import { ACP_CAPABILITIES, type AcpAgentEntry, installCommandOf, specOf } from './acp/entry.js';
import { forgetAcpStatus } from './acp/status.js';
import { genericExtension } from './acp/generic.js';
import { createAcpRuntime } from './acp/runtime.js';
import type { InAppSignIn } from '../../machines/agent-install/sign-in.js';
import type { AgentRuntime, RuntimeId, RuntimeStatus, SignInEnv } from './types.js';

/** The runtime an agent runs on when none is named. */
export const DEFAULT_RUNTIME: RuntimeId = 'claude';

/** The fixed runtimes ("Your agents"): every Beluga has them. */
const RUNTIMES: ReadonlyMap<RuntimeId, AgentRuntime> = new Map([
  [claudeRuntime.id, claudeRuntime],
  [codexRuntime.id, codexRuntime],
  [openCodeRuntime.id, openCodeRuntime],
  [copilotRuntime.id, copilotRuntime],
]);

/** One runtime per ACP agent of yours, made once (made again when you change its command). */
const made = new Map<string, { readonly key: string; readonly rt: AgentRuntime }>();
function acpRuntimeOf(entry: AcpAgentEntry): AgentRuntime {
  // Antigravity runs on its own runtime on the ACP core (its extension: quota, questions, /compact…).
  if (entry.id === antigravityRuntime.id) return antigravityRuntime;
  const key = JSON.stringify([entry.label, entry.command, entry.args, entry.env ?? {}]);
  const had = made.get(entry.id);
  if (had?.key === key) return had.rt;
  const rt = createAcpRuntime(specOf(entry), genericExtension(), ACP_CAPABILITIES);
  made.set(entry.id, { key, rt });
  return rt;
}

/** Your ACP agents' runtimes (Settings › Agent › ACP agents): only the ones you added. */
export function acpRuntimes(): AgentRuntime[] {
  return acpAgents.list().map(acpRuntimeOf);
}

/** The runtime an AgentRef names: a fixed one ('claude', 'codex', 'opencode', 'copilot'), or an ACP agent you added ('antigravity', 'cursor', 'acp-…'); undefined for one this Beluga doesn't run. */
export function runtimeFor(id: RuntimeId = DEFAULT_RUNTIME): AgentRuntime | undefined {
  const fixed = RUNTIMES.get(id);
  if (fixed) return fixed;
  const entry = acpAgents.get(id);
  return entry ? acpRuntimeOf(entry) : undefined;
}

/** The sign-in each runtime is asked about: your default subscription of it (core/subscriptions.ts). */
export type SignInEnvOf = (id: RuntimeId) => SignInEnv | undefined;

/** Every runtime but the default one (your ACP agents too), with whether it's ready here (Codex: installed, signed in) and its models. */
export async function otherRuntimes(signInEnv: SignInEnvOf = () => undefined, only?: readonly string[]): Promise<Array<{ readonly id: RuntimeId; readonly label: string } & RuntimeStatus>> {
  const others = [...RUNTIMES.values(), ...acpRuntimes()].filter((rt) => rt.id !== DEFAULT_RUNTIME && rt.status && (!only || only.includes(rt.id)));
  return Promise.all(others.map(async (rt) => ({ id: rt.id, label: rt.label, ...(await rt.status!(signInEnv(rt.id))) })));
}

/**
 * Every runtime that can say whether it's ready here, Claude Code included (BLG-507: signed in?),
 * asked all at once. One that fails to answer is left out (it keeps what it said before). `only`: just these,
 * as each one asked is a process or two started. Never whose account it is: these go to the pickers, the phone
 * and your other computers.
 */
export async function runtimeStatuses(deps: { readonly claude?: () => Promise<RuntimeStatus>; readonly others?: typeof otherRuntimes; readonly signInEnv?: SignInEnvOf; readonly only?: readonly string[] } = {}): Promise<Array<{ readonly id: RuntimeId } & RuntimeStatus>> {
  const [claude, others] = await Promise.all([
    deps.only && !deps.only.includes(claudeRuntime.id) ? undefined : (deps.claude ?? (() => claudeStatus({ signInEnv: deps.signInEnv?.(claudeRuntime.id) })))().catch(() => undefined),
    (deps.others ?? otherRuntimes)(deps.signInEnv, deps.only).catch(() => []),
  ]);
  return [...(claude ? [{ id: claudeRuntime.id, ...claude }] : []), ...others].map(({ email: _private, ...status }) => status);
}

/** How to sign in to a runtime, as a command for Terminal (Claude Code: `claude auth login`; Codex: `codex login`; OpenCode: `opencode auth login`, a model provider; Copilot: `copilot login`, your GitHub account; an ACP agent: its own, as its entry says (Antigravity: `agy`, which signs in with your Google account on its first start)); undefined for one with no sign-in. `its`: another subscription's variables. */
export function signInCommand(id: RuntimeId, its?: Readonly<Record<string, string>>): readonly string[] | undefined {
  if (id === claudeRuntime.id) return its ? [claudeSignInCommand()[0]!, ...settingsArgs(its, 'claudeai'), 'auth', 'login'] : claudeSignInCommand();
  if (id === codexRuntime.id) return [findCodex() ?? 'codex', ...(its ? AT_OPENAI : []), 'login'];
  if (id === openCodeRuntime.id) return [findOpenCode() ?? 'opencode', 'auth', 'login'];
  if (id === copilotRuntime.id) return [findCopilot() ?? 'copilot', 'login'];
  const entry = acpAgents.get(id);
  const cmd = entry?.signIn?.command;
  if (!entry || !cmd?.length) return undefined;
  // Its own command found where the agent is (an installer's folder the Mac app's PATH lacks).
  return cmd[0] === entry.command ? [findAcpCommand(specOf(entry)) ?? cmd[0]!, ...cmd.slice(1)] : [...cmd];
}

/** Something of an agent changed here (signed in): the next look asks it again. */
export const forgetAgent = (): void => forgetAcpStatus();

/** How to sign out of a runtime that can hold several subscriptions (its own command; run on an added one only); undefined for the others. */
export function signOutCommand(id: RuntimeId, its: Readonly<Record<string, string>>): readonly string[] | undefined {
  if (id === claudeRuntime.id) return [claudeSignInCommand()[0]!, ...settingsArgs(its), 'auth', 'logout'];
  if (id === codexRuntime.id) return [findCodex() ?? 'codex', ...AT_OPENAI, 'logout'];
  return undefined;
}

/** Where an agent's CLI is on this computer, added to your list or not (undefined: not here, or not one Beluga knows). */
export function agentProgram(id: RuntimeId): string | undefined {
  if (id === codexRuntime.id) return findCodex();
  if (id === openCodeRuntime.id) return findOpenCode();
  if (id === copilotRuntime.id) return findCopilot();
  const entry = builtinAcpAgent(id);
  return entry && findAcpCommand(specOf(entry));
}

/** The install command Beluga's own list has for an ACP agent (never one you or the Registry added). */
export const listedInstall = (id: RuntimeId): string | undefined => {
  const entry = builtinAcpAgent(id);
  return entry && installCommandOf(entry);
};

/**
 * How an agent signs in without a terminal; undefined: it needs one, or isn't here. Antigravity's own server
 * opens Google's page (and hears back by itself), or prints it as a link and takes the code. Started plain,
 * not on Beluga's copy of its folder (rules-free.ts), so the sign-in lands in yours.
 */
export function inAppSignIn(id: RuntimeId): InAppSignIn | undefined {
  const bin = id === antigravityRuntime.id ? agentProgram(id) : undefined;
  return bin ? { bin, browser: { args: ['acp'], method: 'oauth-personal' }, code: { args: ['acp', '--login'], link: /https:\/\/accounts\.google\.com\/\S+(?=\s)/ } } : undefined;
}

/** An ACP agent installed from its row goes on your list (one of the fixed agents is there already). */
export function addInstalled(id: RuntimeId): void {
  if (!RUNTIMES.has(id) && builtinAcpAgent(id) && !acpAgents.has(id)) acpAgents.add(id);
  forgetAcpStatus();
}
