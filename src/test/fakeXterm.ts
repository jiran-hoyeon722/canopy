// Stand-ins for xterm (needs canvas) and the Tauri IPC bridge, shared by the terminal tests through vi.mock.
type Handler = (e: KeyboardEvent) => boolean;

export class FakeTerm {
  static all: FakeTerm[] = [];
  cols = 80;
  rows = 24;
  written: string[] = [];
  selection = "";
  disposed = false;
  keyHandler: Handler = () => true;
  textarea: HTMLTextAreaElement | null = null;
  private data: ((d: string) => void)[] = [];
  constructor(public options: Record<string, unknown>) {
    FakeTerm.all.push(this);
  }
  loadAddon() {}
  open(el: HTMLElement) {
    this.textarea = document.createElement("textarea");
    this.textarea.setAttribute("aria-label", "Terminal input");
    el.appendChild(this.textarea);
  }
  attachCustomKeyEventHandler(h: Handler) {
    this.keyHandler = h;
  }
  onData(cb: (d: string) => void) {
    this.data.push(cb);
    return { dispose() {} };
  }
  private resized: ((s: { cols: number; rows: number }) => void)[] = [];
  onResize(cb: (s: { cols: number; rows: number }) => void) {
    this.resized.push(cb);
    return { dispose() {} };
  }
  resize(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.resized.forEach((cb) => cb({ cols, rows }));
  }
  type(d: string) {
    this.data.forEach((cb) => cb(d));
  }
  input(d: string) {
    this.type(d);
  }
  buffer = { active: { cursorX: 0, cursorY: 0, baseY: 0, viewportY: 0 } };
  write(d: string, cb?: () => void) {
    this.written.push(d);
    cb?.();
  }
  focus() {
    this.textarea?.focus();
  }
  hasSelection() {
    return !!this.selection;
  }
  getSelection() {
    return this.selection;
  }
  dispose() {
    this.disposed = true;
  }
}

export class FakeChannel<T> {
  static all: FakeChannel<unknown>[] = [];
  onmessage: (m: T) => void = () => {};
  constructor() {
    FakeChannel.all.push(this as FakeChannel<unknown>);
  }
}
