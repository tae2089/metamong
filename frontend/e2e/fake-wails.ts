// Fake of src/wails.ts for e2e. It follows the Go contract: event name
// surface:changed and the surface.Surface JSON shape.
import type { Surface } from "../src/wails";

export type { Surface, SurfaceKind } from "../src/wails";

const listeners = new Set<(s: Surface) => void>();
const initial: Surface[] = [];

declare global {
  interface Window {
    __metamong: { emit(s: Surface): void; seed(list: Surface[]): void };
  }
}

window.__metamong = {
  emit: (s) => listeners.forEach((cb) => cb(s)),
  seed: (list) => initial.splice(0, initial.length, ...list),
};

export async function listSurfaces(): Promise<Surface[]> {
  return [...initial];
}

export function onSurfaceChanged(cb: (s: Surface) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
