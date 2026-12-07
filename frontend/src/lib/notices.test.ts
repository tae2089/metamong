import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "./i18n";
import {
  addNotice,
  alertFor,
  alertText,
  alertTitle,
  noticeFor,
  noticeText,
  readNotices,
  writeNotices,
  type Notice,
} from "./notices";
import type { SessionInfo } from "./wails";

function info(status: SessionInfo["status"], warnings: string[] = []): SessionInfo {
  return { session_id: "s1", title: "새 세션", status, warnings };
}

function notice(id: string): Notice {
  return { id, sessionId: "s1", sessionTitle: "새 세션", kind: "ended", lines: [] };
}

describe("alertFor", () => {
  it.each([
    ["working", "done", "finished"],
    ["idle", "blocked", "waiting"],
    ["working", "blocked", "waiting"],
    ["done", "blocked", "waiting"],
    ["working", "exited", "ended"],
    ["blocked", "exited", "ended"],
  ] as const)("alerts when %s becomes %s", (before, after, kind) => {
    expect(alertFor(info(before), info(after))).toBe(kind);
  });

  it.each([
    ["blocked", "blocked"],
    ["exited", "blocked"],
    ["exited", "done"],
    ["idle", "working"],
    ["done", "idle"],
    ["idle", "done"],
    ["working", "closed"],
    ["exited", "exited"],
  ] as const)("stays quiet when %s becomes %s", (before, after) => {
    expect(alertFor(info(before), info(after))).toBeNull();
  });

  it("stays quiet for a session it has not seen", () => {
    expect(alertFor(undefined, info("done"))).toBeNull();
  });

  it("says what happened in the UI language", () => {
    expect(alertText("finished")).toBe("Claude가 응답을 마쳤습니다");
    expect(alertText("waiting")).toBe("Claude가 답을 기다립니다");
    expect(alertText("ended")).toBe("세션이 종료되었습니다");
  });
});

describe("alertTitle", () => {
  it("puts a title of several lines on one line", () => {
    expect(alertTitle("fix the build\nand\tcheck logs")).toBe("fix the build and check logs");
  });

  it("drops format characters the notification would refuse", () => {
    expect(alertTitle("a\u202eb \u{1F468}\u200D\u{1F469}")).toBe("ab \u{1F468}\u{1F469}");
  });

  it("names an untitled session", () => {
    expect(alertTitle("")).toBe("새 세션");
    expect(alertTitle("\n\u200b")).toBe("새 세션");
  });
});

describe("noticeFor", () => {
  it("tells when a running session exits", () => {
    expect(noticeFor(info("working"), info("exited"))).toMatchObject({
      sessionId: "s1",
      sessionTitle: "새 세션",
      kind: "ended",
    });
  });

  it("stays quiet for a session that was already exited", () => {
    expect(noticeFor(info("exited"), info("exited"))).toBeNull();
  });

  it("stays quiet when a session closes", () => {
    expect(noticeFor(info("idle"), info("closed"))).toBeNull();
  });

  it("stays quiet for a change between running states", () => {
    expect(noticeFor(info("idle"), info("working"))).toBeNull();
  });

  it("tells about settings files in the folder of a new session", () => {
    expect(noticeFor(undefined, info("idle", [".mcp.json"]))).toMatchObject({
      sessionId: "s1",
      lines: [".mcp.json"],
    });
  });

  it("tells about settings files when an exited session is reopened", () => {
    expect(noticeFor(info("exited"), info("idle", [".mcp.json"]))?.lines).toEqual([".mcp.json"]);
  });

  it("does not repeat the settings files notice while the session runs", () => {
    expect(noticeFor(info("idle", [".mcp.json"]), info("working", [".mcp.json"]))).toBeNull();
  });

  it("stays quiet for a new session without settings files", () => {
    expect(noticeFor(undefined, info("idle"))).toBeNull();
  });
});

describe("addNotice", () => {
  it("puts the new notice first with a fresh id", () => {
    const list = addNotice([notice("old")], {
      sessionId: "s2",
      sessionTitle: "다른 세션",
      kind: "ended",
      lines: [],
    });

    expect(list.map((n) => n.sessionId)).toEqual(["s2", "s1"]);
    expect(list[0]?.id).not.toBe("old");
  });

  it("keeps at most 100 notices and drops the oldest", () => {
    const full = Array.from({ length: 100 }, (_, i) => notice(`n${String(i)}`));

    const list = addNotice(full, notice("x"));

    expect(list).toHaveLength(100);
    expect(list.at(-1)?.id).toBe("n98");
  });

  it("gives two notices added at once different ids", () => {
    const one = addNotice([], notice("x"));
    const two = addNotice(one, notice("x"));

    expect(two[0]?.id).not.toBe(two[1]?.id);
  });
});

describe("noticeText", () => {
  afterEach(async () => {
    localStorage.clear();
    await setLocale("ko");
  });

  it("shows a notice made in another language in the current language", async () => {
    await setLocale("en");
    const ended = noticeFor(info("working"), info("exited"));
    const settings = noticeFor(undefined, info("idle", [".mcp.json"]));
    if (!ended || !settings) throw new Error("no notice");
    writeNotices(
      [addNotice([], ended)[0], addNotice([], settings)[0]].filter((n) => n !== undefined),
    );
    await setLocale("ko");

    expect(readNotices().map(noticeText)).toEqual([
      "세션이 종료되었습니다",
      "작업 폴더에 설정 파일이 있습니다. Agent 동작에 영향을 줄 수 있습니다.",
    ]);
  });

  it("shows the saved text of a notice stored without a kind", () => {
    localStorage.setItem(
      "metamong.notices",
      JSON.stringify([
        { id: "a", sessionId: "s1", sessionTitle: "", text: "The session ended", lines: [] },
      ]),
    );

    expect(readNotices().map(noticeText)).toEqual(["The session ended"]);
  });
});

describe("stored notices", () => {
  afterEach(() => localStorage.clear());

  it("reads back what was written", () => {
    writeNotices([notice("a"), notice("b")]);

    expect(readNotices()).toEqual([notice("a"), notice("b")]);
  });

  it("starts empty with nothing stored", () => {
    expect(readNotices()).toEqual([]);
  });

  it("starts empty when the stored value is not JSON", () => {
    localStorage.setItem("metamong.notices", "{");

    expect(readNotices()).toEqual([]);
  });

  it("drops stored items of the wrong shape", () => {
    localStorage.setItem(
      "metamong.notices",
      JSON.stringify([
        notice("a"),
        { id: 1 },
        { ...notice("b"), lines: [2] },
        { ...notice("c"), kind: "x" },
        { ...notice("d"), kind: undefined },
        null,
      ]),
    );

    expect(readNotices()).toEqual([notice("a")]);
  });

  it("keeps at most 100 stored notices", () => {
    writeNotices(Array.from({ length: 120 }, (_, i) => notice(`n${String(i)}`)));

    expect(readNotices()).toHaveLength(100);
    expect(JSON.parse(localStorage.getItem("metamong.notices") ?? "[]")).toHaveLength(100);
  });
});
