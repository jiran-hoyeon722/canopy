# Repo Board

로컬에 있는 여러 git 저장소의 커밋 그래프를 한 화면에 타일로 모아 보는 데스크톱 앱입니다 (Tauri 2 + React 19).

- 저장소에 커밋·체크아웃·push가 일어나면 `.git` 변경을 감지해 바로 다시 그립니다.
- 원격 변경은 툴바의 자동 fetch 주기(끄기 / 1분 / 5분 / 15분, 기본 5분)로 가져옵니다.

## 설치

### 1. 빌드된 앱 받기

[GitHub Releases](https://github.com/jiran-hoyeon722/repo-graph-board/releases)에 올라온 `.dmg`를 받아 `Repo Board.app`을 응용 프로그램 폴더로 옮깁니다.

서명되지 않은 빌드라서 처음 실행할 때 macOS가 막으면 아래 명령으로 격리 속성을 지운 뒤 다시 엽니다.

```sh
xattr -dr com.apple.quarantine "/Applications/Repo Board.app"
```

릴리스가 아직 없으면 아래처럼 직접 빌드합니다.

### 2. 소스에서 빌드하기

#### 준비물

| 도구 | 확인 명령 | 설치 |
|------|-----------|------|
| Xcode Command Line Tools | `xcode-select -p` | `xcode-select --install` |
| Rust (stable) | `rustc --version` | <https://rustup.rs> |
| Node.js 20 이상 | `node -v` | <https://nodejs.org> |
| pnpm | `pnpm -v` | `corepack enable` 또는 `npm i -g pnpm` |
| git | `git --version` | Xcode CLT에 포함 |

앱은 시스템의 `git` 명령으로 로그를 읽고 fetch합니다. 원격 인증(SSH 키, credential helper)은 터미널에서 `git fetch`가 되는 설정을 그대로 씁니다.

#### 의존성 설치

```sh
git clone https://github.com/jiran-hoyeon722/repo-graph-board.git
cd repo-graph-board
pnpm install
```

#### 개발 모드로 실행

```sh
pnpm tauri dev
```

#### 설치 파일 만들기

```sh
pnpm tauri build
```

결과물은 아래 경로에 생깁니다.

| 결과물 | 경로 |
|--------|------|
| 앱 번들 | `src-tauri/target/release/bundle/macos/Repo Board.app` |
| 디스크 이미지 | `src-tauri/target/release/bundle/dmg/Repo Board_0.1.0_<arch>.dmg` |

`.dmg`를 열어 앱을 응용 프로그램 폴더로 끌어다 놓으면 설치가 끝납니다.

## 테스트

```sh
pnpm exec tsc --noEmit
pnpm test
cd src-tauri && cargo test
```

## 단축키

앱 안에서 `?`를 누르면 전체 단축키 목록이 열립니다.
