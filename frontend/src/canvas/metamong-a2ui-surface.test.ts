import { MessageProcessor } from "@a2ui/web_core/v1_0";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./metamong-a2ui-surface";
import type { MetamongA2uiSurface } from "./metamong-a2ui-surface";

const CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

function create(surfaceId: string, components: unknown[]) {
  return { version: "1.0", createSurface: { surfaceId, catalogId: CATALOG, components } };
}

function textPayload(surfaceId: string, text: string) {
  return [create(surfaceId, [{ id: "root", component: "Text", text }])];
}

/** The text a user sees, read through every shadow root. */
function visibleText(node: Node): string {
  let out = "";
  const root = (node as Element).shadowRoot;
  if (root) out += visibleText(root);
  for (const child of node.childNodes) {
    out += child.nodeType === Node.TEXT_NODE ? child.textContent : visibleText(child);
  }
  return out.replace(/\s+/g, " ");
}

function alertText(el: MetamongA2uiSurface): string {
  return el.shadowRoot?.querySelector('[role="alert"]')?.textContent ?? "";
}

async function settle(el: MetamongA2uiSurface) {
  await el.updateComplete;
  // The A2UI elements render in their own update cycles.
  await new Promise((r) => setTimeout(r, 0));
}

async function mount(surfaceId: string, payload: unknown): Promise<MetamongA2uiSurface> {
  const el = document.createElement("metamong-a2ui-surface");
  el.surfaceId = surfaceId;
  el.payload = payload;
  document.body.append(el);
  await settle(el);
  return el;
}

/** Every element in the tree, through every shadow root. */
function deepAll(node: Node, selector: string): Element[] {
  const out: Element[] = [];
  const root = (node as Element).shadowRoot;
  if (root) out.push(...root.querySelectorAll(selector), ...deepAll(root, selector));
  for (const child of (node as ParentNode).children ?? []) out.push(...deepAll(child, selector));
  return out;
}

function formPayload(surfaceId: string) {
  return [
    create(surfaceId, [
      { id: "root", component: "Column", children: ["name", "send"] },
      { id: "name", component: "TextField", label: "Name", value: { "@path": "/name" } },
      {
        id: "send",
        component: "Button",
        child: "sendLabel",
        action: { event: { name: "submit", context: { name: { "@path": "/name" }, fixed: 1 } } },
      },
      { id: "sendLabel", component: "Text", text: "Send" },
    ]),
  ];
}

async function typeAndSend(el: MetamongA2uiSurface, value: string) {
  const input = deepAll(el, "input")[0] as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await settle(el);
  (deepAll(el, "button")[0] as HTMLButtonElement).click();
  await settle(el);
}

function collectActions(el: MetamongA2uiSurface): unknown[] {
  const got: unknown[] = [];
  el.addEventListener("metamong-action", (e) => got.push((e as CustomEvent).detail));
  return got;
}

describe("metamong-a2ui-surface", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("draws the components of the payload", async () => {
    const el = await mount("greeting", [
      create("greeting", [
        { id: "root", component: "Column", children: ["title", "body"] },
        { id: "title", component: "Text", text: "Hello" },
        { id: "body", component: "Text", text: "World" },
      ]),
    ]);

    expect(visibleText(el)).toContain("Hello");
    expect(visibleText(el)).toContain("World");
    expect(alertText(el)).toBe("");
  });

  it("shows markup in text as plain text", async () => {
    const el = await mount("s", textPayload("s", "<img src=x onerror=alert(1)>"));

    expect(visibleText(el)).toContain("<img src=x onerror=alert(1)>");
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
  });

  it.each([
    [
      "version is not 1.0",
      [{ ...create("s", [{ id: "root", component: "Text", text: "a" }]), version: "v1.0" }],
    ],
    [
      "a component id has a hyphen",
      [create("s", [{ id: "root-text", component: "Text", text: "a" }])],
    ],
    ["the payload is not a list", { version: "1.0" }],
  ])("shows an error and draws nothing when %s", async (_, payload) => {
    const el = await mount("s", payload);

    expect(alertText(el)).not.toBe("");
    expect(visibleText(el).replace(alertText(el), "").trim()).toBe("");
  });

  it.each([
    ["Image", { id: "root", component: "Image", url: "https://example.com/a.png" }],
    ["Video", { id: "root", component: "Video", url: "https://example.com/a.mp4" }],
    ["AudioPlayer", { id: "root", component: "AudioPlayer", url: "https://example.com/a.mp3" }],
  ])("refuses %s because it loads an external URL", async (name, component) => {
    const el = await mount("s", [create("s", [component])]);

    expect(alertText(el)).toContain(name);
    expect(el.shadowRoot?.querySelector("img, video, audio")).toBeNull();
  });

  it("shows an error for an empty message list", async () => {
    const el = await mount("s", []);

    expect(alertText(el)).toContain("createSurface");
  });

  it.each([
    [9_977, false],
    [9_978, true],
  ])(
    "applies the JSON value limit to the whole message list (%i previous items)",
    async (count, rejected) => {
      const processMessages = vi.spyOn(MessageProcessor.prototype, "processMessagesWithErrors");
      const el = await mount("s", [
        ...textPayload("s", "Inventory"),
        ...Object.entries({ current: 10_000, previous: count }).map(([period, length]) => ({
          version: "1.0",
          updateDataModel: {
            surfaceId: "s",
            path: `/${period}`,
            value: Array.from({ length }, () => "in stock"),
          },
        })),
      ]);

      if (rejected) {
        expect(processMessages).not.toHaveBeenCalled();
        expect(alertText(el)).toContain("20,000");
        expect(visibleText(el)).not.toContain("Inventory");
      } else {
        expect(alertText(el)).toBe("");
        expect(visibleText(el)).toContain("Inventory");
      }
    },
  );

  it("applies later updates in the same list", async () => {
    const el = await mount("s", [
      ...textPayload("s", "before"),
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "s",
          components: [{ id: "root", component: "Text", text: "after" }],
        },
      },
    ]);

    expect(alertText(el)).toBe("");
    expect(visibleText(el)).toContain("after");
    expect(visibleText(el)).not.toContain("before");
  });

  it("draws again after the card is removed and put back", async () => {
    const el = await mount("s", textPayload("s", "again"));

    el.remove();
    document.body.append(el);
    await settle(el);

    expect(visibleText(el)).toContain("again");
  });

  it("refuses the openUrl function", async () => {
    const el = await mount("s", [
      create("s", [
        {
          id: "root",
          component: "Button",
          child: "label",
          action: { functionCall: { "@call": "openUrl", args: { url: "https://example.com" } } },
        },
        { id: "label", component: "Text", text: "Open" },
      ]),
    ]);

    expect(alertText(el)).toContain("openUrl");
    expect(visibleText(el)).not.toContain("Open");
  });

  it("draws nothing when a later message in the list fails", async () => {
    const el = await mount("s", [
      ...textPayload("s", "first"),
      { version: "1.0", updateComponents: { surfaceId: "s", components: [] } },
    ]);

    expect(alertText(el)).not.toBe("");
    expect(visibleText(el)).not.toContain("first");
  });

  it("refuses messages for another surface", async () => {
    const el = await mount("mine", textPayload("other", "hidden"));

    expect(alertText(el)).toContain("other");
    expect(visibleText(el)).not.toContain("hidden");
  });

  it("replaces the surface when a new payload with the same id arrives", async () => {
    const el = await mount("s", textPayload("s", "before"));

    el.payload = textPayload("s", "after");
    await settle(el);

    expect(visibleText(el)).toContain("after");
    expect(visibleText(el)).not.toContain("before");
    expect(alertText(el)).toBe("");
  });

  it("clears the error when a valid payload replaces a broken one", async () => {
    const el = await mount("s", { broken: true });

    el.payload = textPayload("s", "fixed");
    await settle(el);

    expect(alertText(el)).toBe("");
    expect(visibleText(el)).toContain("fixed");
  });
  it("reports a button action with the values typed into the form", async () => {
    const el = await mount("s", formPayload("s"));
    const actions = collectActions(el);

    await typeAndSend(el, "Ada");

    expect(actions).toEqual([{ name: "submit", context: { name: "Ada", fixed: 1 } }]);
  });

  it("does not report a functionCall action", async () => {
    const payload = formPayload("s");
    const send = (payload[0].createSurface.components as { id: string; action?: unknown }[]).find(
      (c) => c.id === "send",
    );
    if (send) send.action = { functionCall: { "@call": "required", args: { value: "x" } } };
    const el = await mount("s", payload);
    const actions = collectActions(el);

    await typeAndSend(el, "Ada");

    expect(alertText(el)).toBe("");
    expect(actions).toEqual([]);
  });

  it("ignores actions while locked", async () => {
    const el = await mount("s", formPayload("s"));
    el.locked = true;
    await settle(el);
    const actions = collectActions(el);

    await typeAndSend(el, "Ada");

    expect(actions).toEqual([]);
  });
});
