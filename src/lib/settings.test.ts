import { describe, expect, it } from "vitest";
import { markParts, searchSettings, searchTerms } from "./settings";

const sections = [
  { id: "general", title: "일반", groups: [{ title: "화면", items: [{ id: "zoom", label: "화면 크기", hint: "앱 전체 확대·축소", keywords: ["zoom"] }, { id: "font", label: "글자 크기", keywords: ["font"] }] }] },
  { id: "graph", title: "그래프", groups: [{ title: "표시", items: [{ id: "remote", label: "원격 브랜치 표시", hint: "origin/… 라벨" }, { id: "merges", label: "머지 커밋 흐리게", hint: "머지 커밋 행을 옅게" }] }] },
  { id: "sync", title: "동기화", groups: [{ title: "원격 확인", items: [{ id: "fetch", label: "자동 fetch", hint: "원격 push를 확인하는 주기" }] }] },
];
const ids = (q: string) => searchSettings(sections, q).map((h) => h.item.id);

describe("searchSettings", () => {
  it("returns nothing for an empty query", () => {
    expect(ids("  ")).toEqual([]);
  });

  it("matches label, hint, keywords and the section or group title", () => {
    expect(ids("ZOOM")).toEqual(["zoom"]);
    expect(ids("origin")).toEqual(["remote"]);
    expect(ids("그래프")).toEqual(["remote", "merges"]);
    expect(ids("화면")).toEqual(["zoom", "font"]);
  });

  it("ranks a label hit above a hint or title hit, ties in page order", () => {
    expect(ids("원격")).toEqual(["remote", "fetch"]);
    expect(ids("크기")).toEqual(["zoom", "font"]);
  });

  it("needs every term to hit", () => {
    expect(ids("원격 push")).toEqual(["fetch"]);
    expect(ids("원격 zoom")).toEqual([]);
  });

  it("allows letters-in-order only on the label", () => {
    expect(ids("fth")).toEqual(["fetch"]);
    expect(ids("ogn")).toEqual([]);
  });
});

describe("markParts", () => {
  it("marks every occurrence of every term, case-insensitive", () => {
    expect(markParts("Auto Fetch auto", searchTerms("auto"))).toEqual([
      { text: "Auto", hit: true }, { text: " Fetch ", hit: false }, { text: "auto", hit: true },
    ]);
    expect(markParts("원격 브랜치", ["브랜", "격"])).toEqual([{ text: "원", hit: false }, { text: "격", hit: true }, { text: " ", hit: false }, { text: "브랜", hit: true }, { text: "치", hit: false }]);
  });

  it("leaves text without hits whole", () => {
    expect(markParts("글자 크기", ["zoom"])).toEqual([{ text: "글자 크기", hit: false }]);
  });
});
