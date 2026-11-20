import { msg, str } from "@lit/localize";
/**
 * Builds an A2UI surface from an untrusted agent payload (docs/frontend.md §3,
 * docs/security.md §4).
 */
import {
  MessageProcessor,
  type ActionListener,
  STRICT_VALIDATION,
  basicCatalog,
  type SurfaceGroupModel,
  type SurfaceModel,
} from "@a2ui/web_core/v1_0";
import type { LitComponentApi } from "@a2ui/lit";

/** These load or open the URL the payload gives them. */
const URL_COMPONENTS = new Set(["Image", "Video", "AudioPlayer"]);
const URL_FUNCTIONS = new Set(["openUrl"]);

/** The basic catalog under its own id, minus everything that touches a URL. */
const catalog = basicCatalog.derive({
  catalogId: basicCatalog.id,
  components: [...basicCatalog.components.keys()].filter((name) => !URL_COMPONENTS.has(name)),
  functions: [...basicCatalog.functions.keys()].filter((name) => !URL_FUNCTIONS.has(name)),
});

export type Built =
  | { surface: SurfaceModel<LitComponentApi>; model: SurfaceGroupModel<LitComponentApi> }
  | { error: string };

/** The native button's A2UI host carries the resolved node and its source component. */
export function buttonEventName(element: Element): string | undefined {
  if (!(element instanceof HTMLButtonElement)) return;
  const host = element.closest("a2ui-basic-button");
  if (!host || !("node" in host)) return;
  const node = host.node;
  if (!isObject(node) || !isObject(node.context)) return;
  const component = node.context.componentModel;
  if (!isObject(component) || component.type !== "Button" || !isObject(component.properties)) {
    return;
  }
  const action = component.properties.action;
  if (!isObject(action) || !isObject(action.event)) return;
  return typeof action.event.name === "string" ? action.event.name : undefined;
}

/**
 * Runs the whole message list through a fresh processor. The processor keeps
 * messages that came before a failing one, so any error discards everything.
 */
export function buildSurface(
  surfaceId: string,
  payload: unknown,
  onAction?: ActionListener,
): Built {
  if (!Array.isArray(payload)) {
    return { error: msg("The A2UI payload must be a list (array) of messages") };
  }
  const foreign = foreignSurfaceId(surfaceId, payload);
  if (foreign !== undefined) {
    return {
      error: msg(
        str`A message has surfaceId "${foreign}", which differs from surface_id "${surfaceId}"`,
      ),
    };
  }

  const processor = new MessageProcessor<LitComponentApi>([catalog], onAction, {
    validationConfig: STRICT_VALIDATION,
  });
  const errors = processor.processMessagesWithErrors(payload);
  const surface = processor.model.getSurface(surfaceId);
  if (errors.length > 0 || !surface) {
    processor.model.dispose();
    const reasons = errors.map((e) => e.error.message);
    return {
      error: msg(
        str`Could not draw the A2UI screen: ${reasons.join("; ") || msg("createSurface is missing")}`,
      ),
    };
  }
  return { surface, model: processor.model };
}

/** The first surfaceId in the messages that is not the card's own. */
function foreignSurfaceId(surfaceId: string, messages: unknown[]): string | undefined {
  for (const message of messages) {
    if (!isObject(message)) continue;
    for (const [key, body] of Object.entries(message)) {
      if (key === "version" || !isObject(body)) continue;
      const id = body.surfaceId;
      if (typeof id === "string" && id !== surfaceId) return id;
    }
  }
  return undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
