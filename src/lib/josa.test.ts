import { describe, expect, it } from "vitest";
import { josa, particle } from "./josa";

describe("josa", () => {
  it("picks the particle from the last Hangul syllable", () => {
    expect(josa("사내-위키", "와/과")).toBe("사내-위키와");
    expect(josa("결제-오류-수정", "와/과")).toBe("결제-오류-수정과");
    expect(josa("데이터-파이프라인", "와/과")).toBe("데이터-파이프라인과");
    expect(josa("레포", "을/를")).toBe("레포를");
    expect(josa("브랜치", "이/가")).toBe("브랜치가");
    expect(josa("커밋", "은/는")).toBe("커밋은");
  });

  it("reads Latin and digit endings the way they are said", () => {
    expect(josa("origin/main", "와/과")).toBe("origin/main과");
    expect(josa("origin/feature/login-redesign", "와/과")).toBe("origin/feature/login-redesign과");
    expect(josa("origin/release/2.4", "와/과")).toBe("origin/release/2.4와");
    expect(josa("origin/develop", "와/과")).toBe("origin/develop과");
    expect(josa("origin/master", "와/과")).toBe("origin/master와");
    expect(josa("feat/test", "와/과")).toBe("feat/test와");
    expect(josa("app", "을/를")).toBe("app을");
    expect(josa("git", "을/를")).toBe("git을");
    expect(josa("src/lib", "을/를")).toBe("src/lib을");
    expect(josa("src/hooks/useLive.ts", "을/를")).toBe("src/hooks/useLive.ts를");
    expect(josa("src/tool", "을/를")).toBe("src/tool을");
    expect(josa("feature/billing", "와/과")).toBe("feature/billing과");
    expect(josa("v1", "을/를")).toBe("v1을");
  });

  it("ignores trailing punctuation such as a path slash", () => {
    expect(particle("src/", "을/를")).toBe("를");
    expect(particle("docs/아키텍처/", "을/를")).toBe("를");
    expect(particle("**/*.rs", "을/를")).toBe("를");
  });

  it("uses 로 after a vowel or ㄹ and 으로 after other final consonants", () => {
    expect(josa("보통", "로/으로")).toBe("보통으로");
    expect(josa("작게", "로/으로")).toBe("작게로");
    expect(josa("서울", "로/으로")).toBe("서울로");
    expect(josa("tool", "로/으로")).toBe("tool로");
  });
});
