import { describe, expect, it } from "vitest";
import { buildSessionBackup, parseSessionBackup } from "./session-backup";

describe("session-backup", () => {
  it("serializes and parses a session backup safely while excluding custom-mod and waiting forms", () => {
    const backup = buildSessionBackup({
      title: "Ops Dashboard",
      tags: ["Monitor", "Prod"],
      surfaces: [
        { id: "c1", kind: "markdown", title: "Note", payload: { content: "ok" }, revision: 1 },
        { id: "c2", kind: "custom-mod", title: "Mod", payload: {}, revision: 1 },
        { id: "c3", kind: "a2ui", title: "Form", payload: [], revision: 1, input: "waiting" },
      ],
      layouts: { c1: { x: 0, y: 0, w: 6, h: 4 } },
      messages: [{ id: "m1", role: "user", text: "Hello" }],
    });
    expect(backup.surfaces).toHaveLength(1);
    const parsed = parseSessionBackup(JSON.stringify(backup));
    expect(parsed?.title).toBe("Ops Dashboard");
    expect(parsed?.tags).toEqual(["Monitor", "Prod"]);
    expect(parsed?.surfaces[0].id).toBe("c1");
  });

  it("rejects malformed or non-object backup JSON", () => {
    expect(parseSessionBackup("not-json")).toBeUndefined();
    expect(parseSessionBackup("null")).toBeUndefined();
    expect(parseSessionBackup("[]")).toBeUndefined();
    expect(parseSessionBackup('{"version":2,"surfaces":[]}')).toBeUndefined();
    expect(parseSessionBackup('{"version":1}')).toBeUndefined();
  });
});
