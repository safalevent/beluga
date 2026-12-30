import { z } from 'zod';
import { Ok, SlackWeb } from '../web.js';
import type { WhaleManifest } from './manifest.js';

/**
 * Slack's methods that make, change and delete apps (docs.slack.dev, Add to Slack), called with the
 * team app's user token. Creating is the one step that can't be asked twice: Slack has no list of the
 * apps an app made, and no key that makes a second ask the same one (service.ts keeps that safe).
 */

const Id = z.string().regex(/^A[A-Z0-9]{2,30}$/);
const Created = Ok.extend({ app_id: Id, app_token: z.string().optional(), credentials: z.object({ client_id: z.string(), client_secret: z.string() }).passthrough() });
const Installed = Ok.extend({ api_access_tokens: z.object({ bot_access_token: z.string().optional() }).passthrough().default({}), app_level_token: z.string().optional() });
const Updated = Ok.extend({ permissions_updated: z.boolean().optional() });

export interface MadeApp {
  readonly appId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly appToken?: string;
}

export class SlackApps extends SlackWeb {
  async create(manifest: WhaleManifest): Promise<MadeApp> {
    const r = await this.call('apps.manifest.create', { manifest: JSON.stringify(manifest), generate_app_token: true }, Created, true);
    return { appId: r.app_id, clientId: r.credentials.client_id, clientSecret: r.credentials.client_secret, ...(r.app_token ? { appToken: r.app_token } : {}) };
  }

  /** → whether what changed counts only once it is installed again. */
  async change(appId: string, manifest: WhaleManifest): Promise<boolean> {
    return (await this.call('apps.manifest.update', { app_id: appId, manifest: JSON.stringify(manifest) }, Updated, true)).permissions_updated === true;
  }

  /** Its picture: a PNG between 512 and 2000 px a side. */
  async icon(appId: string, png: Uint8Array): Promise<void> {
    const form = new FormData();
    form.set('app_id', appId);
    form.set('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'whale.png');
    await this.call('apps.icon.set', {}, Ok, form);
  }

  /** Install it, or ask the workspace's admin to: asking again finds the open request, so it is safe to repeat (never two at once). */
  async install(appId: string, why: string): Promise<{ readonly botToken?: string; readonly appToken?: string }> {
    const r = await this.call('apps.managedInstall', { app_id: appId, request_approval: true, approval_request_reason: why.replace(/[<>]/g, '').slice(0, 1_000) }, Installed, true);
    const bot = r.api_access_tokens.bot_access_token;
    return { ...(bot ? { botToken: bot } : {}), ...(r.app_level_token ? { appToken: r.app_level_token } : {}) };
  }

  async remove(appId: string): Promise<void> {
    await this.call('apps.manifest.delete', { app_id: appId }, Ok, true);
  }

  /** Take an app out of the workspace with its own bot token (`this`): its tokens stop, and it stays listed in Slack. */
  async uninstall(clientId: string, clientSecret: string): Promise<void> {
    await this.call('apps.uninstall', { client_id: clientId, client_secret: clientSecret }, Ok);
  }
}
