<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Canopy 로고" />
</p>

<h1 align="center">Canopy</h1>

<p align="center">로컬에 있는 여러 git 저장소의 커밋 그래프를 한 화면에서 실시간으로 내려다보는 macOS 앱</p>

<p align="center">
  <a href="https://github.com/jiran-hoyeon722/canopy/releases/latest"><b>⬇ 최신 버전 내려받기 (.dmg)</b></a>
</p>

레포 하나를 나무 한 그루로 보면, Canopy는 숲 전체를 위에서 내려다보는 시점입니다.

## 주요 기능

| 기능 | 설명 |
|------|------|
| 실시간 반영 | 커밋·브랜치 생성/삭제·체크아웃은 `.git` 감시로 즉시 다시 그립니다. 커밋하지 않은 수정 파일 수는 화면에 보이는 타일만 30초 안에, 나머지는 2분마다 확인합니다. 다른 사람이 원격에 push한 커밋은 자동 fetch 주기에 맞춰 들어옵니다. 창이 숨겨져 있으면(최소화·다른 데스크톱·앱 가리기) 확인과 자동 fetch를 멈췄다가 다시 보일 때 한 번에 따라잡습니다 |
| 자동 fetch | 원격 변경을 정해 둔 주기(끄기 / 1분 / 5분 / 15분, 기본 5분)로 가져옵니다. `Fetch` 버튼으로 즉시 가져올 수도 있습니다. 오프라인이면 fetch하지 않고 툴바에 `오프라인`만 표시하며, 연결되면 화면의 타일부터 가져옵니다. 같은 오류로 거듭 실패하는 레포는 재시도 간격을 실패할 때마다 두 배로(최대 1시간) 늘리고, 다음 재시도 시각을 fetch 버튼 설명에 보여 줍니다 |
| 인앱 터미널 | 화면 아래 패널에서 레포 폴더의 셸을 탭으로 엽니다 (`⌃``) |
| 사용자 배치 | 타일을 끌어다 놓아 순서를 바꾸고, 가장자리를 끌어 너비·높이를 자유롭게 조절합니다. 타일은 높이에 맞춰 빈 곳 없이 채워지며(화면 배치가 저장된 순서와 다를 수 있음), 높이만 바꾸면 그 아래 타일만 위아래로 움직입니다. 너비를 직접 정한 타일 옆에 남는 좁은 틈과 뒤의 어느 타일도 들어갈 수 없는 남는 칸(예: 2열에서 일반 타일 뒤에 전체 너비 타일만 있을 때)은 크기를 정하지 않은 타일이 좁아지거나 넓어져 메우고, 옆에 아무 타일도 못 들어갈 만큼만 남기는 너비는 끄는 동안 빗금으로 표시되며 전체 너비나 그보다 한 타일 폭 좁은 너비로 맞춰집니다 |
| 별칭·이모지 | 레포마다 별칭과 이모지를 붙여 구분합니다. 검색과 ⌘K 팔레트에서도 찾힙니다 |
| 환경설정 (⌘,) | 보드 대신 창 전체에 열리는 설정 화면입니다. 왼쪽 분류(일반·그래프·동기화·정보)와 검색으로 색상 테마, 글자 크기, 행 간격, 흐린 커밋 옵션, fetch 주기, 버전 정보를 찾고, Esc로 보던 보드에 그대로 돌아갑니다 |
| diff 보기 | 파일 diff를 전체 화면으로 열거나, 긴 줄을 줄바꿈해 가로 스크롤 없이 봅니다 |
| 키보드 | `↑↓`/`jk`로 커밋 이동, `⌘K` 명령 팔레트, `?` 전체 단축키. 버튼에 마우스를 올리면 설명이 뜹니다 |
| 다이어그램 | 레포 코드를 Claude Code가 읽고 흐름·구조 다이어그램을 그려 둡니다. 아래 [다이어그램](#다이어그램) 참고 |

## 다이어그램

타일의 `다이어그램` 버튼(또는 ⌘K "다이어그램 만들기…")에서 저장소를 고르고 "로그인부터 첫 화면까지 흐름"처럼 한 줄로 적으면, Canopy가 이 Mac에 설치된 Claude Code를 백그라운드로 실행해 그 저장소의 코드를 근거로 한 인터랙티브 다이어그램(HTML)을 만듭니다. 진행 상황은 타일과 툴바에 4단계(준비·코드 읽기·그리기·검증)로 보이고, 한 번에 하나씩 차례로 만듭니다.

**필요한 것** — 하나라도 없으면 기능이 잠기고, 버튼을 누르면 무엇을 하면 되는지 단계별로 보여 줍니다. 환경설정 › Claude 연동에서 다시 확인할 수 있습니다.

| 항목 | 확인 방법 |
|------|-----------|
| Claude Code 설치 | `claude --version`이 동작해야 합니다 (`~/.local/bin`, Homebrew, npm/nvm 전역 설치 모두 찾습니다) |
| Claude Code 로그인 | `claude auth status`가 로그인 상태여야 합니다. 터미널에서 `claude`를 실행해 `/login` |
| Archify 스킬 | `~/.claude/skills/archify/SKILL.md`와 PATH의 `node` (18 이상). oc 저장소 4곳은 `oc-diagram` 스킬이 있으면 그것을 씁니다 |

**알아 둘 점**

- **사용량은 내 Claude 계정에서 차감됩니다.** Canopy는 Claude Code를 대신 실행할 뿐 별도 요금이나 API 키를 쓰지 않습니다. 한도에 걸리면 "사용 한도에 도달했습니다"로 멈추고, 한도가 풀린 뒤 다시 시도할 수 있습니다.
- **저장소는 읽기만 합니다.** 고정한 기준 커밋(기본 `origin/develop`)의 코드를 읽고, 저장소에 파일을 쓰거나 fetch·checkout 하지 않습니다. 작업 중 파일은 임시 폴더에 만들고 끝나면 지웁니다.
- **저장 위치**: `~/Library/Application Support/dev.local.canopy/diagrams/<저장소별 폴더>/<id>/` 에 `diagram.html`과 `meta.json`이 저장됩니다 (목록의 "Finder에서 보기"). 저장소 안에는 아무것도 남기지 않습니다.
- **보기 창은 격리돼 있습니다.** 다이어그램은 별도 창에서 열리며, 그 창은 Canopy 기능을 호출할 권한이 없고 네트워크도 막혀 있습니다.
- **개인정보**: Canopy는 Claude 자격 증명 파일이나 키체인을 읽지 않습니다. 로그인 여부는 `claude auth status`의 로그인 여부 값만 확인하며, 계정 정보(이메일·조직)는 저장하거나 표시하지 않습니다.
- 기준 커밋 이후 커밋이 쌓이면 목록과 보기 창에 "그 뒤 커밋 N개"가 표시되고, "최신 코드로 다시 만들기"로 새로 그릴 수 있습니다. "대화로 다듬기"는 인앱 터미널에서 그 저장소의 `claude`를 엽니다.

## 설치

### 1. 한 줄로 설치하기 (권장)

터미널에 아래 명령을 붙여 넣습니다. 최신 릴리스의 `.dmg`를 받아 `/Applications/Canopy.app`에 설치(이미 있으면 교체)하고, 처음 열 때 막히지 않도록 격리 표시까지 지웁니다. 실행 중인 Canopy가 있으면 먼저 종료합니다.

```sh
curl -fsSL https://raw.githubusercontent.com/jiran-hoyeon722/canopy/main/install.sh | bash
```

| 환경 변수 | 설명 | 예시 |
|-----------|------|------|
| `CANOPY_VERSION` | 특정 버전 설치 (기본: 최신) | `CANOPY_VERSION=v0.3.0` |
| `INSTALL_DIR` | 설치 위치 (기본: `/Applications`). 폴더가 없으면 만듭니다 | `INSTALL_DIR=~/Applications` |

```sh
curl -fsSL https://raw.githubusercontent.com/jiran-hoyeon722/canopy/main/install.sh | CANOPY_VERSION=v0.3.0 bash
```

업데이트도 같은 명령을 다시 실행하면 됩니다. 앱은 켤 때 하루 한 번 GitHub에서 새 릴리스를 확인해 보드 위에 알려 주며, 환경설정 › 정보에서 설치 명령을 복사하거나 자동 확인을 끌 수 있습니다.

### 2. .dmg로 직접 설치하기

1. [Releases 페이지](https://github.com/jiran-hoyeon722/canopy/releases/latest)에서 `Canopy_<버전>_universal.dmg`를 받습니다. Apple Silicon과 Intel Mac 모두에서 실행됩니다.
2. `.dmg`를 열고 `Canopy.app`을 응용 프로그램 폴더로 끌어다 놓습니다.
3. 처음 열 때 macOS가 막으면 아래 [실행이 안 될 때](#실행이-안-될-때)를 따릅니다.
4. 앱이 열리면 왼쪽 사이드바의 **폴더 추가**로 git 레포가 들어 있는 폴더를 고릅니다. 그 안의 레포를 모두 찾아 타일로 보여 줍니다.

앱은 시스템의 `git` 명령으로 로그를 읽고 fetch합니다. 원격 인증(SSH 키, credential helper)은 터미널에서 `git fetch`가 되는 설정을 그대로 씁니다. `git`이 없다면 `xcode-select --install`로 설치합니다.

### 실행이 안 될 때

`.dmg`로 직접 설치한 앱을 처음 열면 아래 경고가 뜨고 실행되지 않을 수 있습니다.

> Apple은 'Canopy'에 사용자의 Mac에 손상을 입히거나 사용자의 개인정보에 침입할 수 있는 악성 코드가 없음을 확인할 수 없습니다.

Canopy가 Apple Developer ID로 서명·공증되지 않은 빌드라서, 인터넷에서 받은 파일에 붙는 격리 표시(`com.apple.quarantine`)를 보고 Gatekeeper가 막는 것입니다. 둘 중 한 가지로 풀 수 있습니다.

1. **터미널에서 격리 표시 지우기**

   ```sh
   xattr -dr com.apple.quarantine /Applications/Canopy.app
   ```

2. **시스템 설정에서 허용하기**: 경고 창을 닫은 뒤 **시스템 설정 → 개인정보 보호 및 보안**으로 가서 아래쪽 보안 항목의 **"그래도 열기"**를 누르고, 다시 뜨는 확인 창에서 한 번 더 엽니다.

macOS가 "'Canopy'이(가) 손상되었기 때문에 열 수 없습니다"라고 하면 시스템 설정에 "그래도 열기" 버튼이 나오지 않으므로 1번 방법만 통합니다.

한 줄 설치 스크립트는 1번을 자동으로 해 주므로 이 경고가 뜨지 않습니다. 앱이 Developer ID로 서명·공증되면 이 경고 자체가 사라집니다.

### 3. 소스에서 빌드하기

#### 준비물

| 도구 | 확인 명령 | 설치 |
|------|-----------|------|
| Xcode Command Line Tools | `xcode-select -p` | `xcode-select --install` |
| Rust (stable) | `rustc --version` | <https://rustup.rs> |
| Node.js 20 이상 | `node -v` | <https://nodejs.org> |
| pnpm | `pnpm -v` | `corepack enable` 또는 `npm i -g pnpm` |
| git | `git --version` | Xcode CLT에 포함 |

#### 의존성 설치

```sh
git clone https://github.com/jiran-hoyeon722/canopy.git
cd canopy
pnpm install
```

#### 개발 모드로 실행

```sh
pnpm tauri dev
```

#### 설치 파일 만들기

```sh
# 이 Mac의 CPU용
pnpm tauri build

# Apple Silicon + Intel 공용 (rustup target add x86_64-apple-darwin 필요)
pnpm tauri build --target universal-apple-darwin
```

| 결과물 | 경로 |
|--------|------|
| 앱 번들 | `src-tauri/target/release/bundle/macos/Canopy.app` |
| 디스크 이미지 | `src-tauri/target/release/bundle/dmg/Canopy_<버전>_<arch>.dmg` |

Universal 빌드는 `src-tauri/target/universal-apple-darwin/release/bundle/` 아래에 생깁니다.

## 테스트

```sh
pnpm exec tsc --noEmit
pnpm test
cd src-tauri && cargo test
```

## QA 모드 (개발용)

Rust 백엔드 없이 일반 브라우저에서 UI를 띄워 보는 모드입니다. Tauri IPC를 `@tauri-apps/api/mocks`로 가짜 응답으로 바꾸며, 이 코드(`src/qa/`)는 `pnpm build` 결과물에 들어가지 않습니다.

```sh
pnpm dev:mock          # http://localhost:1430
```

| URL 파라미터 | 뜻 |
|------|------|
| `?fixture=synthetic` | 합성 레포 (기본 62개: 큰 레포·병합·태그·원격 브랜치·작업 중 변경, 빈 레포·분리된 HEAD·오류 레포·서브모듈 사본·linked worktree 포함) |
| `?fixture=real` | `.qa/fixtures.json` 스냅샷. 파일이 있으면 파라미터 없이도 이쪽을 씁니다 |
| `?repos=N` | 레포 개수 |
| `?empty=1` | 스캔 폴더 없이 시작 (빈 화면 확인용) |
| `?update=new` | 업데이트 확인이 새 버전(v9.9.9)을 돌려줌. `fail`은 네트워크 실패, 생략하면 최신 버전. 자동 확인은 첫 로드 3초 뒤, 하루 한 번만 하므로 다시 보려면 환경설정 › 정보 › [지금 확인] |
| `?claude=none` | Claude Code 연동 상태. `none`(설치 안 됨)·`login`(로그인 필요)·`skill`(Archify 스킬 없음)·`ready`(기본) |

실제 레포 스냅샷은 읽기 전용 git 명령(status, log)만으로 만들며 `.qa/`는 git에 올라가지 않습니다.

```sh
pnpm qa:snapshot ~/Workspaces [--limit 200] [--depth 2]
```

브라우저 콘솔의 `window.__qa`로 실시간 이벤트를 흉내 냅니다. 레포는 `__qa.repos()`의 index(이름순) 또는 경로·이름으로 지정합니다.

| 함수 | 동작 |
|------|------|
| `newCommit(repo, subject?)` | HEAD에 커밋을 하나 추가 |
| `moveBranch(repo, branch?, sha?)` | 로컬 브랜치를 다른 커밋으로 옮김 |
| `checkout(repo, branch?)` | 브랜치 전환 (생략하면 다음 로컬 브랜치) |
| `rewriteHistory(repo, count?)` | 최근 커밋을 새 해시로 다시 씀 (amend/rebase) |
| `fetchUpdate(repo, count?)` | 원격 브랜치에 커밋이 들어온 것처럼 만듦 |
| `stashes(repo, n)` | stash 개수를 n으로 바꿈 (`git stash`/`drop`처럼) |
| `fetchError(repo, message?)` | 이후 fetch가 실패함. `null`을 넘기면 해제 |
| `logError(repo, message?)` | 이후 로그·diff 읽기가 실패함 (기본: 20초 타임아웃 문구). `null`을 넘기면 해제 |
| `unwatched(repos \| "all")` | 감시 실패 레포를 지정하고 새로고침. `[]`로 해제 |
| `claudeState(state)` | Claude Code 연동 상태를 `none`·`login`·`skill`·`ready`로 바꾸고 창 포커스를 흉내 내 다시 확인시킴 |
| `diagramFail(reason)` | 실행 중인(없으면 다음) 다이어그램 작업을 `limit`·`auth`·`timeout`으로 실패시킴. `auth`는 연동 상태도 로그인 필요로 바꿈. 가짜 작업은 약 6초에 걸쳐 준비→코드 읽기→그리기→검증을 거쳐 완료됨 |

다이어그램의 [터미널에서 로그인]·[대화로 다듬기]는 가짜 셸에 실행할 `claude` 명령을 한 줄 보여 주기만 합니다.

목(mock)이 없는 명령을 앱이 부르면 콘솔에 `[qa]` 오류가 찍힙니다.
