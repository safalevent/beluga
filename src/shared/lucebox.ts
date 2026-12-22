/**
 * A Lucebox (BLG-1731): a computer that runs local models under its own manager. Its engine
 * (luce_server) listens on 8080, and its gateway in front of it on 8081: the gateway shares the GPU
 * with the image model and with training, and asks for a key. Beluga works through the gateway, never
 * around it, and never starts, stops or changes a model there: people do that in the Lucebox panel.
 *
 * What its /v1/models says, read here (read in lucebox-manage 0.10.22): the engine's own models have
 * `owned_by: "luce"` and a `context_length`. With Cloud help or Lucebox Mix on, the list also has the
 * cloud partner and `lucebox-subagent`, with no field that says "cloud". Pure and browser-safe.
 */

/** The engine's usual port, and the panel's. */
export const LUCE_ENGINE_PORT = 8080;
export const LUCEBOX_PANEL_PORT = 7744;
/** The `Server` header of every answer of the gateway's own (the panel says LuceboxManage). */
const GATEWAY_SERVER = /^LuceboxPrivateAPI\//;
const GATEWAY_ERROR = 'lucebox_proxy_error';

const ENGINE = 'luce';
const MANAGER = 'lucebox';
/** Ids that only ever run in the cloud: Mix's own, and the partners' ("glm-5.3-private"). */
const CLOUD_ID = /^lucebox-subagent$|-private$/;

/** Lucebox's own agents get at most this much output, and never more than a quarter of the context. */
const MAX_OUTPUT = 32_768;

export interface LuceModel {
  readonly id: string;
  /** The model's context window, in tokens. */
  readonly context?: number;
  /** It runs in the cloud. Claude Code can't use it: /v1/messages stays on the box, and the local engine would answer under its name. */
  readonly cloud?: true;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** The gateway's own refusal without a (right) key: both its header and its error type. */
export function isGatewayRefusal(server: string | null | undefined, body: unknown): boolean {
  return isGatewayServer(server) && isObj(body) && isObj(body.error) && body.error.type === GATEWAY_ERROR;
}
export const isGatewayServer = (server: string | null | undefined): boolean => GATEWAY_SERVER.test(server ?? '');

/** The reason in an error's body ({"error":{"message"}}), in the server's own words. */
export function errorReason(body: unknown): string | undefined {
  const message = isObj(body) && isObj(body.error) ? body.error.message : undefined;
  return typeof message === 'string' && message.trim() ? message.trim().slice(0, 300) : undefined;
}

/** The models of a /v1/models list that a Lucebox (its engine or its gateway) wrote. Undefined: another server's list. */
export function luceModels(body: unknown): LuceModel[] | undefined {
  const rows = (isObj(body) && Array.isArray(body.data) ? body.data : []).filter(isObj).filter((r) => typeof r.id === 'string' && r.id !== '');
  if (!rows.some((r) => r.owned_by === ENGINE || r.owned_by === MANAGER)) return undefined;
  const engineListed = rows.some((r) => r.owned_by === ENGINE);
  return rows.map((r) => {
    const id = String(r.id);
    const context = typeof r.context_length === 'number' && r.context_length > 0 ? Math.floor(r.context_length) : undefined;
    // The gateway writes a local model's entry itself when its engine gives no list: local when nothing else is.
    const cloud = r.owned_by !== ENGINE && (engineListed || CLOUD_ID.test(id));
    return { id, ...(context ? { context } : {}), ...(cloud ? { cloud: true as const } : {}) };
  });
}

/** Whether this Lucebox may send work to the cloud now (Cloud help or Lucebox Mix is on). */
export const cloudOn = (models: readonly LuceModel[]): boolean => models.some((m) => m.cloud);

/** A model's limits as Lucebox gives them to the agents it starts: its context, and output of at most a quarter of it. */
export function luceLimits(model: LuceModel | undefined): { readonly context?: number; readonly output?: number } {
  return model?.context ? { context: model.context, output: Math.min(MAX_OUTPUT, Math.floor(model.context / 4)) } : {};
}
