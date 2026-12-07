import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputState, Surface } from "../lib/wails";

const fake = vi.hoisted(() => ({
  submits: [] as unknown[][],
  cancels: [] as unknown[][],
  updates: [] as unknown[][],
  fail: false,
  rejected: new Set<(sessionId: string, surfaceId: string, revision: number) => void>(),
}));

vi.mock("../lib/wails", () => ({
  submitForm: (...args: unknown[]) => {
    fake.submits.push(args);
    return fake.fail ? Promise.reject(new Error("emit failed")) : Promise.resolve();
  },
  cancelForm: (...args: unknown[]) => {
    fake.cancels.push(args);
    return fake.fail ? Promise.reject(new Error("emit failed")) : Promise.resolve();
  },
  updateSurfacePayload: (...args: unknown[]) => {
    fake.updates.push(args);
    return Promise.resolve({});
  },
  onFormRejected: (cb: (sessionId: string, surfaceId: string, revision: number) => void) => {
    fake.rejected.add(cb);
    return () => fake.rejected.delete(cb);
  },
}));

import "./metamong-surface-card";
import type { MetamongSurfaceCard } from "./metamong-surface-card";

const CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const session = "s1";

function form(input: InputState | undefined, revision = 3): Surface {
  return {
    id: "deploy",
    kind: "a2ui",
    title: "Deploy",
    revision,
    input,
    payload: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: "deploy",
          catalogId: CATALOG,
          components: [
            { id: "root", component: "Column", children: ["name", "send", "details"] },
            { id: "name", component: "TextField", label: "Name", value: { "@path": "/name" } },
            {
              id: "send",
              component: "Button",
              child: "sendLabel",
              action: { event: { name: "submit", context: { name: { "@path": "/name" } } } },
            },
            { id: "sendLabel", component: "Text", text: "Send" },
            {
              id: "details",
              component: "Button",
              child: "detailsLabel",
              action: { event: { name: "open", context: { surface_id: "detail" } } },
            },
            { id: "detailsLabel", component: "Text", text: "Details" },
          ],
        },
      },
    ],
  };
}

/** Every element in the tree, through every shadow root. */
function deepAll(node: Node, selector: string): Element[] {
  const out: Element[] = [];
  const root = (node as Element).shadowRoot;
  if (root) out.push(...root.querySelectorAll(selector), ...deepAll(root, selector));
  for (const child of (node as ParentNode).children ?? []) out.push(...deepAll(child, selector));
  return out;
}

async function settle() {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

async function mount(s: Surface): Promise<MetamongSurfaceCard> {
  const el = document.createElement("metamong-surface-card");
  el.sessionId = session;
  el.surface = s;
  document.body.append(el);
  await settle();
  return el;
}

function cancelButton(el: MetamongSurfaceCard): HTMLButtonElement | null {
  return el.shadowRoot?.querySelector("button.cancel") ?? null;
}

/** Types into the A2UI text field and clicks the A2UI button. */
async function typeAndSend(el: MetamongSurfaceCard, value: string) {
  const input = deepAll(el, "input")[0] as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await settle();
  const send = deepAll(el, "button").find((b) => b.textContent?.includes("Send"));
  (send as HTMLButtonElement).click();
  await settle();
}

function statusText(el: MetamongSurfaceCard): string {
  return el.shadowRoot?.querySelector(".input-status")?.textContent?.trim() ?? "";
}

async function reject(sessionId: string, surfaceId: string, revision: number) {
  for (const cb of fake.rejected) cb(sessionId, surfaceId, revision);
  await settle();
}

function alertText(el: MetamongSurfaceCard): string {
  return el.shadowRoot?.querySelector('[role="alert"]')?.textContent ?? "";
}

function isLocked(el: MetamongSurfaceCard): boolean {
  return el.shadowRoot?.querySelector("metamong-a2ui-surface")?.locked ?? false;
}

describe("metamong-surface-card form", () => {
  beforeEach(() => {
    fake.submits = [];
    fake.cancels = [];
    fake.fail = false;
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("submits the typed values of a waiting form", async () => {
    const el = await mount(form("waiting"));

    await typeAndSend(el, "api");

    expect(fake.submits).toEqual([[session, "deploy", 3, { name: "api" }]]);
  });

  it("locks the form after a submit so it is not sent twice", async () => {
    const el = await mount(form("waiting"));

    await typeAndSend(el, "api");
    await typeAndSend(el, "again");

    expect(fake.submits).toHaveLength(1);
    expect(isLocked(el)).toBe(true);
  });

  it("cancels a waiting form", async () => {
    const el = await mount(form("waiting"));

    cancelButton(el)?.click();
    await settle();

    expect(fake.cancels).toEqual([[session, "deploy", 3]]);
  });

  it.each([
    ["submitted", "제출됨"],
    ["cancelled", "취소됨"],
    ["timeout", "시간 초과"],
  ] as const)(
    "keeps an ended %s form read-only while allowing a detail panel",
    async (state, label) => {
      const el = await mount(form(state));
      const opened: unknown[] = [];
      el.addEventListener("panel-open", (event) => {
        if (event instanceof CustomEvent) opened.push(event.detail);
      });

      await typeAndSend(el, "api");
      const details = deepAll(el, "button").find((button) =>
        button.textContent?.includes("Details"),
      );
      if (!(details instanceof HTMLButtonElement)) throw new Error("Missing Details button");
      details.click();

      expect(statusText(el)).toBe(label);
      expect(isLocked(el)).toBe(true);
      expect(cancelButton(el)).toBeNull();
      expect(deepAll(el, "input[inert]")).toHaveLength(1);
      expect(opened).toEqual(["detail"]);
      expect(fake.submits).toEqual([]);
    },
  );

  it("opens a detail panel while a submit is being sent", async () => {
    const el = await mount(form("waiting"));
    const opened: unknown[] = [];
    el.addEventListener("panel-open", (event) => {
      if (event instanceof CustomEvent) opened.push(event.detail);
    });

    await typeAndSend(el, "api");
    const details = deepAll(el, "button").find((button) => button.textContent?.includes("Details"));
    if (!(details instanceof HTMLButtonElement)) throw new Error("Missing Details button");
    details.click();

    expect(opened).toEqual(["detail"]);
    expect(isLocked(el)).toBe(true);
    expect(fake.submits).toHaveLength(1);
  });

  it("becomes read-only when the form ends while shown", async () => {
    const el = await mount(form("waiting"));

    el.surface = { ...form("waiting"), input: "timeout" };
    await settle();

    expect(statusText(el)).toBe("시간 초과");
    expect(isLocked(el)).toBe(true);
    expect(cancelButton(el)).toBeNull();
  });

  it("unlocks and shows an error when the submit cannot be sent", async () => {
    fake.fail = true;
    const el = await mount(form("waiting"));

    await typeAndSend(el, "api");

    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain(
      "보내지 못했습니다",
    );
    expect(isLocked(el)).toBe(false);
  });

  it("unlocks and shows an error when the backend rejects the submit", async () => {
    const el = await mount(form("waiting"));
    await typeAndSend(el, "api");

    await reject(session, "deploy", 3);

    expect(alertText(el)).toContain("받아들여지지 않았습니다");
    expect(isLocked(el)).toBe(false);
    await typeAndSend(el, "api");
    expect(fake.submits).toHaveLength(2);
  });

  it("unlocks the cancel button when the backend rejects the cancel", async () => {
    const el = await mount(form("waiting"));
    cancelButton(el)?.click();
    await settle();

    await reject(session, "deploy", 3);

    expect(alertText(el)).toContain("받아들여지지 않았습니다");
    expect(cancelButton(el)?.disabled).toBe(false);
  });

  it.each([
    ["another session", "s2", "deploy", 3],
    ["another surface", session, "other", 3],
    ["another revision", session, "deploy", 2],
  ] as const)("ignores a rejection of %s", async (_, sessionId, surfaceId, revision) => {
    const el = await mount(form("waiting"));
    await typeAndSend(el, "api");

    await reject(sessionId, surfaceId, revision);

    expect(alertText(el)).toBe("");
    expect(isLocked(el)).toBe(true);
  });

  it("keeps an ended form read-only after a late rejection", async () => {
    const el = await mount(form("waiting"));
    await typeAndSend(el, "api");
    el.surface = { ...form("waiting"), input: "submitted" };
    await settle();

    await reject(session, "deploy", 3);

    expect(alertText(el)).toBe("");
    expect(isLocked(el)).toBe(true);
  });

  it("stops listening for rejections when removed", async () => {
    const el = await mount(form("waiting"));

    el.remove();

    expect(fake.rejected.size).toBe(0);
  });

  it("takes a new revision of the same form as a new request", async () => {
    const el = await mount(form("waiting", 3));
    await typeAndSend(el, "api");

    el.surface = form("waiting", 4);
    await settle();
    await typeAndSend(el, "web");

    expect(fake.submits.map((s) => s[2])).toEqual([3, 4]);
  });

  it("does not send actions of a render_ui card", async () => {
    const el = await mount(form(undefined));

    await typeAndSend(el, "api");

    expect(fake.submits).toEqual([]);
    expect(cancelButton(el)).toBeNull();
    expect(statusText(el)).toBe("");
  });

  it("renders metamong-whiteboard for whiteboard surface kind", async () => {
    const el = await mount({
      id: "wb1",
      kind: "whiteboard",
      title: "Architecture",
      payload: {
        elements: [{ id: "n1", type: "rect", x: 10, y: 10, w: 100, h: 50, label: "App" }],
      },
      revision: 1,
    });
    expect(el.shadowRoot?.querySelector("metamong-whiteboard")).not.toBeNull();
  });

  it("renders metamong-data-table for table surface kind", async () => {
    const el = await mount({
      id: "tbl1",
      kind: "table",
      title: "Services",
      payload: {
        rows: [{ name: "auth", rps: 120 }],
      },
      revision: 1,
    });
    expect(el.shadowRoot?.querySelector("metamong-data-table")).not.toBeNull();
  });

  it.each([
    ["kpi", "metamong-kpi", { items: [{ label: "Users", value: 42 }] }],
    ["kanban", "metamong-kanban", { columns: [{ id: "c1", title: "To Do", cards: [] }] }],
    ["diff", "metamong-diff-viewer", { before: "a", after: "b" }],
    ["markdown", "metamong-markdown-card", { content: "# Report" }],
    ["timeline", "metamong-timeline", { items: [{ title: "Start", start: "2026-12-01" }] }],
    ["mermaid", "metamong-mermaid", { code: "graph TD; A-->B;" }],
    ["logs", "metamong-logs", { entries: [{ message: "started" }] }],
    ["checklist", "metamong-checklist", { items: [{ text: "Step 1", checked: false }] }],
    ["calendar", "metamong-calendar", { events: [{ title: "Ship", date: "2026-12-15" }] }],
  ] as const)("renders %s for %s surface kind", async (kind, tag, payload) => {
    const el = await mount({
      id: `s-${kind}`,
      kind,
      title: kind,
      payload,
      revision: 1,
    });
    expect(el.shadowRoot?.querySelector(tag)).not.toBeNull();
  });

  it("persists payload edits via updateSurfacePayload when metamong-payload-edit fires", async () => {
    fake.updates.length = 0;
    const el = await mount({
      id: "cl1",
      kind: "checklist",
      title: "Runbook",
      payload: { items: [{ id: "1", text: "Check", checked: false }] },
      revision: 1,
    });
    const checklist = el.shadowRoot?.querySelector("metamong-checklist") as HTMLElement;
    checklist.dispatchEvent(
      new CustomEvent("metamong-payload-edit", {
        detail: { payload: { items: [{ id: "1", text: "Check", checked: true }] } },
        bubbles: true,
        composed: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.updates.length).toBe(1);
    expect(fake.updates[0][0]).toBe(session);
    expect(fake.updates[0][1]).toBe("cl1");
  });
});
