// The only module that imports the Wails runtime and generated bindings.
// Tests and the e2e fake runtime replace this module alone.
import { Events } from "@wailsio/runtime";
import { Service as CanvasService } from "../bindings/github.com/doodlincorp/metamong/internal/canvas";
import { SessionService } from "../bindings/github.com/doodlincorp/metamong/internal/desktop";
import { SurfaceChanged } from "../bindings/events";

export type SurfaceKind = "a2ui" | "vega-lite";

/** Mirrors Go surface.Surface. */
export interface Surface {
  id: string;
  kind: SurfaceKind;
  title?: string;
  payload: unknown;
  /** Store-assigned; higher is newer. */
  revision: number;
}

// Until the canvas gets per-session tabs, it shows the surfaces of every
// open session in one list.
export async function listSurfaces(): Promise<Surface[]> {
  const sessions = (await SessionService.List()) ?? [];
  const lists = await Promise.all(sessions.map((s) => CanvasService.Surfaces(s.session_id)));
  return lists.flatMap((l) => (l ?? []) as Surface[]);
}

/** Subscribes to surface changes and returns the unsubscribe function. */
export function onSurfaceChanged(cb: (s: Surface) => void): () => void {
  return Events.On(SurfaceChanged, (ev) => cb(ev.data.surface as Surface));
}
