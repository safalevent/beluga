import type { Method } from './api.js';

/**
 * Calls safe to send again when a link dropped before the answer came (BLG-1724): they only read, so
 * one that ran twice did nothing twice. Anything else may have run on the other computer, and says so
 * instead. A method not named here is never sent again.
 */
const READS: readonly Method[] = [
  'diff.load',
  'files.loadDir',
  'files.version',
  'files.localImage',
  'files.read',
  'files.readRange',
  'files.places',
  'files.searchContent',
  'files.searchNames',
  'files.listNames',
  'local.listDirs',
  'local.statFiles',
  'attachments.read',
  'workspaces.branches',
  'workspaces.worktreeInfo',
  'workspaces.binarySides',
  'workspaces.diffAhead',
  'workbench.excerpt',
  'workbench.setupLog',
  'workbench.prConversation',
  'workbench.search',
  'git.log',
  'git.mergePreview',
  'issues.get',
  'ci.log',
  'agent.steps',
  'agent.step',
  'claudeCode.steps',
  'claudeCode.step',
  'claudeCode.outputs',
  'claudeCode.output',
  'claudeCode.taskOutput',
  'env.get',
  'env.overview',
  'sentinel.runs',
  'sentinel.runGet',
  'sentinel.metricRead',
  'sentinel.envGet',
  'sentinel.podEnvGet',
  'factory.queue.list',
  'factory.setup.status',
  'factory.item.ending',
  'factory.chats.list',
  'factory.chats.read',
  'factory.chats.search',
  'factory.chats.wait',
  'machines.ask.wait',
  'machines.placement',
  'machines.ready.status',
  'machines.setup.status',
  'machines.download.piece',
  'machines.download.thumb',
  'machines.upload.check',
  'machines.ssh.here',
];
const SAFE: ReadonlySet<string> = new Set(READS);

export const safeToRepeat = (method: string): boolean => SAFE.has(method);

/** Why a call that isn't sent again failed: it reached the link, and nobody knows if it ran. */
export const mayHaveRun = (name: string): string => `The link to ${name} dropped before it answered. It may have run there: check before you try again.`;
