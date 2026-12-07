import { describe, expect, it } from "vitest";
import { gitErrorSummary } from "./gitError";

describe("gitErrorSummary", () => {
  it("names the common git failures in one line", () => {
    expect(gitErrorSummary("fatal: bad object HEAD")).toMatch(/손상/);
    expect(gitErrorSummary("fatal: detected dubious ownership in repository at '/x'")).toMatch(/safe\.directory/);
    expect(gitErrorSummary("fatal: not a git repository (or any of the parent directories): .git")).toMatch(/git 저장소를 찾지 못했습니다/);
    expect(gitErrorSummary("fatal: Unable to create '/x/.git/index.lock': File exists.")).toMatch(/잠그고/);
    expect(gitErrorSummary("git 실행 실패: No such file or directory (os error 2)")).toMatch(/git을 실행하지 못했습니다/);
    expect(gitErrorSummary("xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)")).toMatch(/Xcode Command Line Tools/);
    expect(gitErrorSummary("git을 찾을 수 없습니다 (Xcode Command Line Tools 설치 필요)")).toMatch(/Xcode Command Line Tools/);
  });

  it("shows the backend's timeout sentence as it is", () => {
    expect(gitErrorSummary("git이 20초 안에 응답하지 않았습니다")).toBe("git이 20초 안에 응답하지 않았습니다");
  });

  it("falls back to a generic line", () => {
    expect(gitErrorSummary("something odd")).toBe("그래프를 읽지 못했습니다.");
  });
});
