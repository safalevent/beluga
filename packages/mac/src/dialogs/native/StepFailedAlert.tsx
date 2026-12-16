import { MAIN_FOLDER_STEPS } from '@beluga/shared/step-failure.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Alert } from '../../components/Alert.js';
import { useApi, useApp } from '../../lib/beluga.js';
import type { NativeSheet } from '../../lib/sheets.js';
import s from './step-failed.module.css';

/**
 * A branch step didn't go (BLG-1428): never a button that does nothing. What it said, and Fix with
 * Your Agent: in this worktree's chat, or for main-folder steps (Push main, Update main) in a chat
 * made to sync main, as the main folder is read-only for a worktree's agent.
 */
export function StepFailedAlert({ sheet, close }: { sheet: Extract<NativeSheet, { kind: 'step_failed' }>; close: () => void }) {
  const api = useApi();
  const projectId = useApp((st) => findWorkspace(st.projects, sheet.wsId)?.projectId);
  const fix = (): void => {
    close();
    if (MAIN_FOLDER_STEPS.has(sheet.step) && projectId) void api.git.askClaude(projectId, `${sheet.label} failed: ${sheet.error}`.slice(0, 2000));
    else void api.workspaces.fixFailedStep(sheet.wsId, sheet.label.slice(0, 120), sheet.error.slice(0, 2000));
  };
  return (
    <Alert
      icon="alert"
      tone="caution"
      title={`${sheet.label.replace(/…$/, '')} didn’t go through`}
      message={
        <>
          <p className={s.said}>{sheet.error}</p>
          <p>Your agent can find out why and fix it. Nothing is forced or thrown away.</p>
        </>
      }
      confirm={{ label: 'Fix with Your Agent', onClick: fix }}
      cancel="Close"
      onCancel={close}
    />
  );
}
