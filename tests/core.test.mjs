import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

class TFolder {
  constructor(path) { this.path = path; }
}
class MarkdownView {
  getMode() { return "source"; }
}
class TestElement extends EventTarget {
  children = [];
  style = {};
  attributes = {};
  clientHeight = 640;
  ownerDocument = { documentElement: { clientHeight: 800 } };
  classList = { add() {}, toggle() {} };
  createEl(tag, options = {}) {
    const el = Object.assign(new TestElement(), { tag, ...options });
    this.children.push(el);
    return el;
  }
  createDiv(options) { return this.createEl("div", options); }
  replaceChildren() { this.children = []; }
  appendChild(child) { this.children.push(child); }
  setAttribute(key, value) { this.attributes[key] = value; }
  setPointerCapture() {}
  focus() {}
  querySelector(selector) {
    for (const child of this.children) {
      if (child.tag === selector || child.cls === selector) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
  }
}
globalThis.ResizeObserver = class {
  constructor(callback) { this.callback = callback; }
  observe() {}
  disconnect() {}
};
const host = {
  TFolder,
  MarkdownView,
  Component: class {},
  MarkdownRenderer: {
    async render(app, markdown, body, path, owner) {
      app.renders.push({ markdown, body, path, owner });
      if (app.fail) throw new Error("render");
      body.createEl("p", { text: markdown });
    },
  },
  ItemView: class {
    constructor(leaf) { this.app = leaf.app ?? { loadLocalStorage: () => null }; }
    contentEl = new TestElement();
    addChild(owner) { return owner; }
    removeChild(owner) { owner.removed = true; }
    async open() { await this.onOpen(); }
    async close() { await this.onClose(); }
  },
  Modal: class {
    constructor(app) { this.app = app; }
    modalEl = new TestElement();
    contentEl = new TestElement();
    setTitle(title) { this.title = title; }
    open() {
      // Obsidian saves the window selection for focus restoration before onOpen.
      this.selection = { range: null, focusEl: null };
      this.onOpen();
    }
    close() { this.onClose(); }
  },
  FuzzySuggestModal: class {},
  PluginSettingTab: class {
    constructor(app) { this.app = app; }
    containerEl = new TestElement();
  },
  Setting: class {
    setName() { return this; }
    setDesc() { return this; }
    addButton() { return this; }
    addComponent() { return this; }
  },
  setIcon() {},
  getFrontMatterInfo(raw) {
    const match = raw.match(/^---\n([\s\S]*?)\n---\n/);
    return { exists: Boolean(match), frontmatter: match?.[1] ?? "", contentStart: match?.[0].length ?? 0 };
  },
  parseYaml: JSON.parse,
  stringifyYaml: JSON.stringify,
};

const files = ["markdown", "search", "library", "agent", "conversations", "note-editor", "course-rules", "documents", "cloud-parse", "importer", "model", "model-settings", "provider-modal", "model-profile", "settings", "chat-view", "ask-modal"];
const { outputFiles } = await build({
  stdin: { contents: files.map((file) => `export * from "./src/${file}.ts";`).join("\n"), resolveDir: process.cwd() },
  bundle: true, format: "cjs", platform: "browser", external: ["obsidian"], write: false,
});
const module = { exports: {} };
new Function("module", "exports", "require", outputFiles[0].text)(module, module.exports, (name) => {
  assert.equal(name, "obsidian");
  return host;
});
const core = module.exports;

function appWithFiles(initial = {}) {
  const objects = new Map();
  let stamp = 0;
  function add(path, data) {
    const name = path.split("/").pop();
    const file = { path, name, basename: name.replace(/\.[^.]+$/, ""), extension: name.split(".").pop() };
    objects.set(path, file);
    update(file, data);
    return file;
  }
  function update(file, data) {
    file.data = data;
    file.stat = { mtime: ++stamp, size: typeof data === "string" ? data.length : data.byteLength };
  }
  for (const [path, data] of Object.entries(initial)) add(path, data);
  const vault = {
    getAbstractFileByPath: (path) => objects.get(path) ?? null,
    getFileByPath: (path) => {
      const file = objects.get(path);
      return file && !(file instanceof TFolder) ? file : null;
    },
    getAllFolders: () => Array.from(objects.values()).filter((file) => file instanceof TFolder),
    getFiles: () => Array.from(objects.values()).filter((file) => !(file instanceof TFolder)),
    getMarkdownFiles: () => vault.getFiles().filter((file) => file.extension === "md"),
    cachedRead: async (file) => file.data,
    read: async (file) => file.data,
    readBinary: async (file) => file.data,
    process: async (file, callback) => update(file, callback(file.data)),
    createFolder: async (path) => {
      if (objects.has(path)) throw new Error("Already exists");
      const folder = new TFolder(path);
      objects.set(path, folder);
      return folder;
    },
    create: async (path, data) => {
      if (objects.has(path)) throw new Error("Already exists");
      return add(path, data);
    },
    createBinary: async (path, data) => vault.create(path, data),
  };
  const app = {
    vault,
    metadataCache: { resolvedLinks: {}, getFileCache: () => null },
    workspace: { getLeavesOfType: () => [] },
  };
  return { app, update };
}

test("选区和小节修改保留 YAML、标题、换行与相邻小节", () => {
  const note = "---\r\n课程: 计算机\r\n---\r\n# 原理\r\n\r\n    示例\r\n\r\n## 下一节\r\n保留";
  const cursor = note.indexOf("示例");
  const range = core.editRange(note, cursor, cursor, "rewrite");
  const edit = core.makePatch(note, range.from, range.to, "改写");
  assert.equal(edit.before, "    示例");
  assert.equal(note.slice(0, edit.from) + edit.after + note.slice(edit.to),
    "---\r\n课程: 计算机\r\n---\r\n# 原理\r\n\r\n改写\r\n\r\n## 下一节\r\n保留");
  assert.throws(() => core.editRange(note, 0, 14, "rewrite"), /属性区/);
  assert.deepEqual(core.makePatch("甲\r\n乙", 2, 2, "补充"), { from: 1, to: 1, before: "", after: "\r\n\r\n补充\r\n" });
  assert.equal(core.makePatch("原文\n# 后一节", 0, 3, "新文").after, "新文\n");
  const fenced = "# 真实\n" + "```md\n## 代码\n```\n";
  assert.deepEqual(core.sectionsOf(fenced).flatMap((section) => section.heading ?? []), ["真实"]);
});

test("检索正文、YAML 与反链，分开同名笔记并刷新修改后的索引", async () => {
  const { app, update } = appWithFiles({
    "课程/分散.md": "# 概念\n条件概率用来更新先验。",
    "甲/基础.md": '---\n{"aliases":["复习材料"], "截止时间":"周日"}\n---\n',
    "乙/基础.md": "# 旁证\n跨目录的参考资料。",
  });
  app.metadataCache.resolvedLinks["乙/基础.md"] = { "课程/分散.md": 1 };
  const library = new core.VaultLibrary(app);
  const active = { path: "课程/分散.md", text: "# 概念\n新选区", from: 6, to: 9 };
  const related = await library.search("没有命中的词", active);
  assert.equal(related[0].path, "乙/基础.md");
  assert.equal((await library.search("新选区", active))[0].path, active.path);
  const metadata = await library.search("截止时间");
  assert.match(metadata[0].text, /周日/);
  assert.equal((await library.search("条件概率"))[0].heading, "概念");
  update(app.vault.getFileByPath("课程/分散.md"), "# 概念\n高斯分布");
  assert.equal((await library.search("高斯分布"))[0].path, "课程/分散.md");
  assert.match((await library.read(active.path, { active })).text, /新选区/);
});

test("模型可再读其他文件，引用与实际片段绑定", async () => {
  const { app } = appWithFiles({
    "课程/问题.md": "# 问题\n条件概率",
    "术语/独立性.md": "# 定义\n独立事件满足乘法关系。",
  });
  app.metadataCache.resolvedLinks["课程/问题.md"] = { "术语/独立性.md": 1 };
  const library = new core.VaultLibrary(app);
  let calls = 0;
  const model = {
    async complete(messages, tools) {
      calls++;
      assert.ok(tools?.some((tool) => tool.function.name === "read_note"));
      if (calls === 1) return { role: "assistant", content: null, tool_calls: [{
        id: "call", type: "function", function: { name: "read_note", arguments: '{"path":"术语/独立性.md","heading":"定义"}' },
      }] };
      const source = JSON.parse(messages.at(-1).content);
      assert.match(source.text, /乘法关系/);
      return { role: "assistant", content: `乘法关系 [${source.id}] [S999](https://example.invalid)` };
    },
  };
  const active = { path: "课程/问题.md", text: "# 问题\n条件概率", from: 5, to: 9 };
  const answer = await core.askVault(model, library, "请解释", active);
  assert.equal(calls, 2);
  assert.equal(answer.sources[0].path, "术语/独立性.md");
  assert.doesNotMatch(answer.text, /S999|example\.invalid/);
});

test("编辑器变更、文件切换和同步写入都会使预览失效", async () => {
  const { app, update } = appWithFiles({ "目标.md": "# 课\n旧正文", "其他.md": "其他" });
  const file = app.vault.getFileByPath("目标.md");
  let value = file.data;
  const editor = {
    getValue: () => value, offsetToPos: (offset) => offset,
    replaceRange: (after, from, to) => { value = value.slice(0, from) + after + value.slice(to); },
  };
  const view = Object.assign(new MarkdownView(), { file, editor });
  app.workspace.getLeavesOfType = () => [{ view }];
  const snapshot = { file, path: file.path, text: value, from: 4, to: 7, editor };
  const patch = core.makePatch(value, 4, 7, "新正文");
  value = "# 课\n另存的内容";
  await assert.rejects(core.applyNotePatch(app, snapshot, patch), /已变化/);
  value = snapshot.text;
  view.file = app.vault.getFileByPath("其他.md");
  await assert.rejects(core.applyNotePatch(app, snapshot, patch), /已变化/);
  view.file = file;
  update(file, "# 课\n同步过来的正文");
  await assert.rejects(core.applyNotePatch(app, snapshot, patch), /已变化/);
  update(file, snapshot.text);
  await core.applyNotePatch(app, snapshot, patch);
  assert.equal(value, "# 课\n新正文");
});

test("归档使用明确目录、课程别名与索引，歧义时保留所有候选", () => {
  const courses = core.parseRules({ courses: [
    { id: "CS101", aliases: ["计算机导论"], folder: "课程/计算机" },
    { id: "MATH2", aliases: ["高等数学"], folder: "课程/数学" },
  ] }).courses;
  const indexes = [{ folder: "课程/物理", terms: ["光电效应"] }];
  const choose = (text, override = "") => core.chooseRoute("课件.pdf", text, override, courses, indexes, []);
  assert.equal(choose("CS101_W2").folder, "课程/计算机");
  assert.equal(choose("CS1010").folder, undefined);
  assert.equal(choose("光电效应").folder, "课程/物理");
  assert.deepEqual(choose("计算机导论与高等数学").candidates, ["课程/计算机", "课程/数学"]);
  assert.equal(choose("CS101", "手动/新课").folder, "手动/新课");
  assert.throws(() => core.portablePath("../私有"));
  assert.throws(() => core.portablePath("课程/CON.txt"));
  assert.equal(core.safeStem("CON"), "_CON");
});

test("先预览再写入，附件部分失败可重试，已有笔记不覆盖", async () => {
  const { app } = appWithFiles({
    "课程/讲义.md": "已有",
    "模板.md": '---\n{"type":"course-note"}\n---\n\n# {{title}}\n\n{{summary}}',
  });
  await app.vault.createFolder("课程");
  const bytes = new TextEncoder().encode("fixture").buffer;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
  const draft = {
    name: "讲义.pdf", kind: "pdf", bytes, hash, pending: false, summary: "要点 [P2]", sources: [2],
    route: { folder: "课程" }, missing: [1],
  };
  const rules = core.parseRules({ courses: [{ id: "101", folder: "课程", template: "模板.md" }] });
  const plan = await core.planImport(app, draft, "课程", rules, core.occupiedPaths(app));
  assert.notEqual(plan.path, "课程/讲义.md");
  assert.match(plan.markdown, /#page=2/);
  assert.match(plan.markdown, /"type":"course-note"/);
  assert.equal(app.vault.getFileByPath(plan.attachment), null);
  const create = app.vault.create;
  app.vault.create = async (path, content) => {
    if (path === plan.path) throw new Error("write interrupted");
    return create(path, content);
  };
  await assert.rejects(core.writeImport(app, plan), /write interrupted/);
  assert.ok(app.vault.getFileByPath(plan.attachment));
  app.vault.create = create;
  assert.equal(await core.writeImport(app, plan), plan.path);
  assert.equal((await core.knownHashes(app)).get(hash), plan.path);
  assert.equal(await app.vault.read(app.vault.getFileByPath("课程/讲义.md")), "已有");
  await assert.rejects(core.writeImport(app, plan), /已有文件/);
});

test("PDF.js 逐页保留出处并释放解析任务", async () => {
  let destroyed = false;
  const source = new Uint8Array([37, 80, 68, 70]).buffer;
  host.loadPdfJs = async () => ({ getDocument(options) {
    assert.notEqual(options.data.buffer, source);
    assert.equal(options.isEvalSupported, false);
    return {
      destroy: async () => { destroyed = true; },
      promise: Promise.resolve({
        numPages: 2,
        getPage: async (number) => ({
          getTextContent: async () => ({ items: number === 1 ? [] : [{ str: "牛顿", hasEOL: true }, { str: "定律" }] }),
        }),
      }),
    };
  } });
  assert.deepEqual(await core.parseDocument("pdf", source), [{ number: 1, text: "" }, { number: 2, text: "牛顿\n定律" }]);
  assert.equal(destroyed, true);
});

test("云端任务先保存再取结果，恢复时复用已有任务", async () => {
  const calls = [];
  host.requestUrl = async (input) => {
    calls.push(input);
    let json;
    if (input.url.endsWith("/files")) json = { id: "uploaded" };
    if (input.url.endsWith("/parse")) {
      assert.equal(JSON.parse(input.body).input_options.presentation.include_hidden_slides, true);
      json = { id: "job-1" };
    }
    if (input.url.includes("/job-1?")) json = { job: { status: "COMPLETED" }, markdown: { pages: [
      { page_number: 2, markdown: "第二张", success: true }, { page_number: 1, success: false },
    ] } };
    assert.ok(json);
    return { status: 200, json };
  };
  const doc = { hash: "test", name: "课程.pptx", kind: "pptx", bytes: new Uint8Array([80, 75]).buffer };
  let stored;
  const pending = { get: async () => stored, put: async (value) => { stored = value; } };
  const signal = new AbortController().signal;
  const job = await core.startCloudParse(doc, "fake-key", pending, signal);
  assert.equal(stored.job, "job-1");
  assert.match(calls[0].contentType, /multipart\/form-data/);
  assert.equal((await core.startCloudParse(doc, "fake-key", pending, signal)).job, "job-1");
  assert.equal(calls.length, 2);
  assert.deepEqual(await core.getCloudPages(job, "fake-key", signal), [{ number: 1, text: "" }, { number: 2, text: "第二张" }]);
  assert.equal(core.chatUrl("http://127.0.0.1:11434/v1/", "local"), "http://127.0.0.1:11434/v1/chat/completions");
  assert.throws(() => core.chatUrl("https://example.invalid/v1", "local"), /本机模式/);
});

function chatSetup() {
  const { app } = appWithFiles({ "A/课程.md": "甲的选区", "B/课程.md": "乙的选区" });
  const records = new Map();
  app.loadLocalStorage = (key) => records.get(key);
  app.saveLocalStorage = (key, value) => records.set(key, structuredClone(value));
  const create = () => new core.ConversationStore(app, new core.VaultLibrary(app), () => {});
  const [a, b] = app.vault.getMarkdownFiles();
  const snapshot = (file) => ({ file, path: file.path, text: file.data, from: 0, to: file.data.length });
  return { app, create, a, b, snapshot, records };
}

test("同名笔记并发问答、固定与跟随互不串话，追问只携带本页历史", async () => {
  const { create, a, b, snapshot } = chatSetup();
  const store = create();
  const first = store.select(a);
  const delayed = Promise.withResolvers();
  const pending = store.send(first, "问题甲", () => ({ complete: () => delayed.promise }), snapshot(a));
  first.draft = "甲草稿";
  const second = store.select(b, true);
  store.follow(a);
  assert.equal(store.current, second);
  const answer = (content) => () => ({ complete: async () => ({ role: "assistant", content }) });
  await store.send(second, "问题乙", answer("乙答案"), snapshot(b));
  delayed.resolve({ role: "assistant", content: "甲答案 [S1]" });
  await pending;
  assert.equal(store.current, second);
  assert.equal(second.turns[0].answer, "乙答案");
  assert.equal(first.turns[0].selection, a.data);
  assert.equal(first.turns[0].sources[0].path, a.path);
  assert.ok(first.turns[0].steps.includes("读取 · " + a.path));
  store.select(b);
  store.follow(a);
  assert.equal(store.current, first);
  assert.equal(first.draft, "甲草稿");
  let history;
  await store.send(first, "继续", () => ({ complete: async (messages) => {
    history = messages.slice(1, -1);
    return { role: "assistant", content: "更多" };
  } }), snapshot(a));
  assert.deepEqual(JSON.parse(history[0].content), { question: "问题甲", selection: a.data });
  assert.equal(history[1].content.trim(), "甲答案");
  assert.equal(history.length, 2);
});

test("关闭后迟到的回答无法覆盖重开的页面，保留、重命名和丢弃在重启后生效", async () => {
  const { create, a, snapshot, records } = chatSetup();
  const store = create();
  const page = store.select(a);
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  await store.send(page, "首次", () => ({ complete: async () => ({ content: "保留的回答" }) }), snapshot(a));
  const task = store.send(page, "请再解释", () => ({ complete: () => {
    started.resolve();
    return delayed.promise;
  } }), snapshot(a));
  await started.promise;
  page.draft = "草稿";
  store.close(page);
  assert.equal(store.current, undefined);
  store.retain(page, true);
  assert.doesNotMatch(JSON.stringify([...records.values()]), /"editor"|"preview"|"running"|"file"/);
  store.rename("A", "C");
  a.path = "C/课程.md";
  const next = create();
  const reopened = next.select(a);
  delayed.resolve({ content: "过期" });
  await task;
  assert.equal(reopened.turns[0].answer, "保留的回答");
  assert.equal(reopened.turns[1].error, "已停止");
  assert.equal(page.turns[1].answer, "");
  assert.equal(reopened.draft, "草稿");
  next.close(reopened);
  next.retain(reopened, false);
  assert.deepEqual(create().select(a).turns, []);
});

test("Obsidian 通过 open 挂载侧栏，关闭后还能重新打开", async () => {
  const { create, a } = chatSetup();
  const store = create();
  store.select(a);
  const view = new core.ChatView({}, store, { pickFile() {}, importFiles() {} });
  for (let i = 0; i < 2; i++) {
    await view.open();
    assert.equal(view.contentEl.querySelector("kuling-context").textContent, a.path);
    assert.ok(view.contentEl.querySelector("textarea"));
    assert.ok(view.contentEl.querySelector("kuling-log"));
    await view.close();
    assert.equal(view.contentEl.children.length, 0);
  }
});

test("提问浮窗展示原选区，取消不发送，填写提示词并提交只发送一次", async () => {
  const { a } = chatSetup();
  const sent = [];
  const show = (selection) => {
    const modal = new core.AskModal({ loadLocalStorage: () => null }, a, selection, async (question) => sent.push(question), () => {});
    modal.open();
    assert.deepEqual(modal.selection, { range: null, focusEl: null });
    assert.ok(modal.contentEl.querySelector("textarea"));
    assert.equal(modal.contentEl.querySelector("button").text, "取消");
    assert.equal(modal.contentEl.querySelector("mod-cta").text, "提交");
    return modal.contentEl;
  };
  const blank = show("");
  assert.equal(blank.querySelector("kuling-context").text, a.path);
  blank.querySelector("button").dispatchEvent(new Event("click"));
  assert.equal(blank.children.length, 0);
  const root = show("甲的选区");
  assert.equal(root.querySelector("blockquote").text, "甲的选区");
  const input = root.querySelector("textarea");
  const submit = root.querySelector("mod-cta");
  assert.equal(submit.disabled, true);
  input.value = "  说明关键假设  ";
  input.dispatchEvent(new Event("input"));
  assert.deepEqual(sent, []);
  assert.equal(submit.disabled, false);
  submit.dispatchEvent(new Event("click"));
  submit.dispatchEvent(new Event("click"));
  await Promise.resolve();
  assert.deepEqual(sent, ["说明关键假设"]);
  assert.equal(root.children.length, 0);
});

test("模型回答按笔记路径渲染 Markdown，刷新时复用，切换与关闭时释放", async () => {
  const { create, a, b } = chatSetup();
  const store = create();
  const app = { renders: [], loadLocalStorage: () => null };
  const view = new core.ChatView({ app }, store, { pickFile() {}, importFiles() {} });
  const answer = "## 示例\n\n**说明**\n\n- 项目\n\n$E=mc^2$\n\n~~~python\nprint(42)\n~~~";
  const turn = { answer, question: "**提问**", mode: "ask", steps: [], sources: [] };
  store.select(a).turns.push(turn);
  await view.open();
  const root = view.contentEl;
  assert.equal(app.renders.length, 1);
  assert.equal(app.renders[0].path, a.path);
  assert.equal(app.renders[0].markdown, answer);
  assert.equal(root.querySelector("kuling-question").children[0].text, turn.question);
  assert.equal(root.querySelector("kuling-response").children[0], app.renders[0].body);
  view.render();
  assert.equal(app.renders.length, 1);
  app.fail = true;
  store.select(b).turns.push({ ...turn });
  view.render();
  await Promise.resolve();
  assert.ok(app.renders[0].owner.removed);
  assert.equal(app.renders[1].body.textContent, answer);
  assert.equal(app.renders[1].path, b.path);
  await view.close();
  assert.ok(app.renders[1].owner.removed);
});

test("回答里的嵌入和插件代码以文字展示", () => {
  const text = "![图片](https://example.org/p.png)\n![[笔记]]\n~~~dataviewjs\n1 + 2\n~~~";
  assert.equal(core.answerMarkdown(text), "&#33;[图片](https://example.org/p.png)\n&#33;[[笔记]]\n~~~\n1 + 2\n~~~");
});

test("输入框支持拖动和键盘调高，重开还原，按钮无重复 title 提示", async () => {
  const { a, create } = chatSetup();
  const store = create();
  store.select(a);
  const prefs = new Map();
  const app = { loadLocalStorage: (key) => prefs.get(key), saveLocalStorage: (key, value) => prefs.set(key, value) };
  const view = new core.ChatView({ app }, store, { pickFile() {}, importFiles() {} });
  await view.open();
  const root = view.contentEl;
  const buttons = (node) => {
    if (node.tag === "button") {
      assert.equal(node.attr?.title, undefined);
      assert.equal(node.title, undefined);
    }
    node.children.forEach(buttons);
  };
  buttons(root);
  const grip = root.querySelector("kuling-grip");
  const input = root.querySelector("textarea");
  const fire = (type, args) => grip.dispatchEvent(Object.assign(new Event(type), args));
  fire("pointerdown", { button: 0, pointerId: 1, clientY: 400 });
  fire("pointermove", { pointerId: 1, clientY: 320 });
  fire("lostpointercapture", { pointerId: 1 });
  assert.equal(input.style.height, "164px");
  fire("keydown", { key: "ArrowUp" });
  await view.close();
  await view.open();
  assert.equal(root.querySelector("textarea").style.height, "180px");
  await view.close();
});

test("迁移旧设置并区分同名模型，按厂商使用独立密钥，删除当前厂商后不自动换服务", async () => {
  const { app, records } = chatSetup();
  const old = {
    mode: "local", cloudModel: "shared", cloudEndpoint: "https://a.invalid/v1", cloudKey: "vendor-a",
    localModel: "shared", localEndpoint: "http://localhost:11434/v1", parseKey: "parse",
  };
  records.set("kuling-settings", old);
  app.secretStorage = { getSecret: (key) => "test-only-" + key };
  assert.equal(core.activeChoice(app).provider.mode, "local");
  assert.equal(core.parseKey(app), "test-only-parse");
  const custom = {
    id: "b", name: "服务 B", mode: "cloud", endpoint: "https://b.invalid/v1", keyId: "vendor-b",
    models: core.modelIds(" shared,  long-id\nshared ， other "),
  };
  assert.deepEqual(custom.models, ["shared", "long-id", "other"]);
  assert.throws(() => core.saveProvider(app, { ...custom, endpoint: "http://b.invalid" }), /HTTPS/);
  assert.throws(() => core.saveProvider(app, { ...custom, models: [] }), /模型 ID/);
  core.saveProvider(app, custom);
  assert.equal(core.activeChoice(app).provider.mode, "local");
  const choices = core.modelChoices(core.getSettings(app));
  assert.equal(new Set(choices.map((entry) => entry.value)).size, 5);
  const requests = [];
  host.requestUrl = async (input) => {
    requests.push([input.url, input.headers.Authorization, JSON.parse(input.body).model]);
    return { status: 200, json: { choices: [{ message: { content: "完成" } }] } };
  };
  for (const choice of [choices[0], choices[1], choices[3]]) {
    core.chooseModel(app, choice.value);
    await core.selectedModel(app).complete([]);
  }
  assert.deepEqual(requests, [
    ["https://a.invalid/v1/chat/completions", "Bearer test-only-vendor-a", "shared"],
    ["http://localhost:11434/v1/chat/completions", undefined, "shared"],
    ["https://b.invalid/v1/chat/completions", "Bearer test-only-vendor-b", "long-id"],
  ]);
  assert.equal(core.parseKey(app), "test-only-parse");
  assert.doesNotMatch(JSON.stringify([...records.values()]), /test-only-/);
  core.removeProvider(app, custom.id);
  assert.equal(core.activeChoice(app), undefined);
  assert.throws(() => core.selectedModel(app), /选择模型/);
  assert.throws(() => core.chooseModel(app, choices[3].value), /重新选择/);
});

test("侧栏与浮窗同步模型和独立思考强度，切换只影响新请求", async () => {
  const { app, create, a } = chatSetup();
  app.workspace.getActiveViewOfType = () => null;
  app.workspace.getMostRecentLeaf = () => null;
  core.saveProvider(app, { id: "lab", name: "实验室", endpoint: "http://localhost:8080/v1",
    keyId: "", mode: "local", models: ["first", "second"] });
  const requests = [];
  host.requestUrl = async (input) => {
    requests.push(JSON.parse(input.body));
    return { status: 200, json: { choices: [{ message: { content: "ok" } }] } };
  };
  const store = create();
  const page = store.select(a);
  const view = new core.ChatView({ app }, store, { pickFile() {}, importFiles() {}, refresh: () => view.render() });
  await view.open();
  const controls = view.contentEl.querySelector("kuling-controls");
  const [file, mode, model, effort, send] = controls.children;
  assert.deepEqual([file.attr["aria-label"], mode.attr["aria-label"], model.attr["aria-label"], send.text],
    ["导入文件", "操作", "切换模型", "发送"]);
  assert.deepEqual(mode.children.map((node) => node.text), ["问答", "插入至笔记", "改写选区或小节"]);
  effort.value = "high";
  effort.dispatchEvent(new Event("change"));
  const pending = store.send(page, "问一", () => core.selectedModel(app));
  model.value = model.children[0].children[1].attr.value;
  model.dispatchEvent(new Event("change"));
  assert.equal(core.activeChoice(app).model, "second");
  assert.equal(effort.value, "");
  const modal = new core.AskModal(app, a, "", async () => {}, () => {}, () => view.render());
  modal.open();
  const [pick, strength] = modal.contentEl.querySelector("kuling-model-row").children;
  assert.equal(pick.value, model.value);
  strength.value = "low";
  strength.dispatchEvent(new Event("change"));
  assert.equal(effort.value, "low");
  await pending;
  await store.send(page, "问二", () => core.selectedModel(app));
  assert.deepEqual(requests.map(r => [r.model, r.reasoning_effort]), [["first", "high"], ["second", "low"]]);
  assert.deepEqual(page.turns.map((turn) => turn.modelLabel), ["实验室 · first · 思考：高", "实验室 · second · 思考：低"]);
  pick.value = pick.children[0].children[0].attr.value;
  pick.dispatchEvent(new Event("change"));
  assert.equal(strength.value, "high");
  assert.equal(effort.value, "high");
  modal.close();
  await view.close();
});

test("浮窗可拖动和用键盘调高，独立记忆高度并保留侧栏偏好", () => {
  const { app, a, records } = chatSetup();
  records.set("kuling-composer-height", 156);
  const modal = new core.AskModal(app, a, "选区", async () => {}, () => {});
  modal.open();
  const grip = modal.contentEl.querySelector("kuling-grip");
  const fire = (type, args) => grip.dispatchEvent(Object.assign(new Event(type), args));
  fire("pointerdown", { button: 0, pointerId: 1, clientY: 250 });
  fire("pointermove", { pointerId: 1, clientY: 180 });
  fire("lostpointercapture", { pointerId: 1 });
  fire("keydown", { key: "ArrowDown" });
  modal.close();
  modal.open();
  assert.equal(modal.contentEl.querySelector("textarea").style.height, "138px");
  assert.equal(records.get("kuling-composer-height"), 156);
  modal.close();
});

test("图谱范围限制初始检索、工具调用和已有缓存，没有链接时只读当前笔记", async () => {
  const { app } = appWithFiles({
    "A.md": "当前", "B.md": "出链", "C.md": "反链", "D.md": "隐私资料", "E.md": "嵌入",
  });
  app.metadataCache.resolvedLinks = { "A.md": { "B.md": 1 }, "C.md": { "A.md": 1 }, "B.md": { "D.md": 1 } };
  app.metadataCache.getFileCache = file => file.path === "A.md" ? { embeds: [{ link: "E#标题" }] } : null;
  app.metadataCache.getFirstLinkpathDest = path => app.vault.getFileByPath(path + ".md");
  const library = new core.VaultLibrary(app);
  const active = { path: "A.md", text: "当前", from: 0, to: 0 };
  const read = app.vault.cachedRead;
  app.vault.cachedRead = file => {
    assert.notEqual(file.path, "D.md");
    return read(file);
  };
  await library.search("隐私资料", active);
  app.vault.cachedRead = read;
  assert.equal((await library.search("隐私资料"))[0].path, "D.md");
  const model = { async complete(messages, tools) {
    assert.ok(!tools.some(t => t.function.name === "list_folders"));
    assert.doesNotMatch(messages[1].content, /隐私资料|D\.md/);
    if (messages.length === 2) {
      assert.deepEqual(JSON.parse(messages[1].content).sources.map(s => s.path).sort(), ["A.md","B.md","C.md","E.md"]);
      return { role: "assistant", content: null, tool_calls: [
        ["read_note", { path: "D.md" }], ["linked_notes", { path: "B.md" }], ["search_notes", { query: "隐私资料" }],
      ].map(([name,args],i) => ({ id: String(i), type: "function", function: { name, arguments: JSON.stringify(args) } })) };
    }
    assert.ok(JSON.parse(messages[3].content).error);
    assert.doesNotMatch(JSON.stringify(messages.slice(3)), /隐私资料|D\.md/);
    return { role: "assistant", content: "完成" };
  } };
  await core.askVault(model, library, "解释", active);
  app.metadataCache.resolvedLinks = {};
  app.metadataCache.getFileCache = () => null;
  assert.deepEqual(await library.search("隐私资料", active), []);
});

test("全局提示词与思考档位按请求生效，恢复默认时省略参数", async () => {
  const { app } = appWithFiles();
  let saved;
  app.loadLocalStorage = () => saved;
  app.saveLocalStorage = (_, data) => { saved = data; };
  core.setGlobalPrompt(app, "简明回答");
  core.saveProvider(app, { id: "a", name: "A", mode: "cloud", endpoint: "https://a.invalid", keyId: "", models: ["x"] });
  core.setModelEffort(app, core.activeChoice(app).value, "high");
  const bodies = [];
  host.requestUrl = async input => {
    bodies.push(JSON.parse(input.body));
    return { status: 200, json: { choices: [{ message: { content: "完成" } }] } };
  };
  const messages = [{ role: "system", content: "保留引用" }];
  const model = core.selectedModel(app);
  await model.complete(messages);
  await model.complete(messages);
  assert.equal(bodies[1].messages[0].content, "简明回答\n\n保留引用");
  assert.equal(bodies[1].reasoning_effort, "high");
  core.setGlobalPrompt(app, "");
  core.setModelEffort(app, core.activeChoice(app).value, "");
  await core.selectedModel(app).complete(messages);
  assert.ok(!("reasoning_effort" in bodies[2]));
  assert.equal(bodies[2].messages[0].content, "保留引用");
});

test("旧档位迁移到已有模型，同名模型按厂商隔离，删除后不保留档位", () => {
  const { app, records } = chatSetup();
  const provider = { id: "a", name: "甲", endpoint: "https://a.invalid", mode: "cloud", keyId: "", models: ["x", "y"] };
  records.set("kuling-settings", { providers: [provider], effort: "medium" });
  const [x, y] = core.modelChoices(core.getSettings(app));
  core.setModelEffort(app, x.value, "high");
  core.saveProvider(app, { ...provider, id: "b", name: "乙", models: ["x"] });
  const other = core.modelChoices(core.getSettings(app))[2];
  const efforts = () => core.getSettings(app).efforts;
  assert.equal(efforts()[other.value], undefined);
  core.setModelEffort(app, other.value, "low");
  assert.equal(efforts()[x.value], "high");
  assert.equal(efforts()[y.value], "medium");
  core.saveProvider(app, { ...provider, models: ["y"] });
  core.saveProvider(app, provider);
  assert.equal(efforts()[x.value], undefined);
  assert.equal(efforts()[other.value], "low");
  core.removeProvider(app, "b");
  assert.deepEqual(efforts(), { [y.value]: "medium" });
});

test("提供商列表、展开模型、修改配置、取消与保存", () => {
  const { app } = chatSetup();
  const provider = { id: "a", name: "甲", endpoint: "https://a.invalid", mode: "cloud", keyId: "", models: ["x", "y"] };
  core.saveProvider(app, provider);
  const tab = new core.KuLingSettingsTab(app, {}, async () => {}, () => {});
  tab.display();
  assert.equal(tab.containerEl.querySelector("kuling-providers").children.length, 2);
  const change = save => {
    const modal = new core.ProviderModal(app, provider, () => {});
    modal.open();
    const root = modal.contentEl;
    const card = root.querySelector("kuling-model-list").children[1];
    const body = card.querySelector("kuling-editor");
    assert.equal(body.hidden, true);
    card.querySelector("kuling-expand").dispatchEvent(new Event("click"));
    assert.equal(body.hidden, false);
    const name = body.querySelector("input");
    name.value = "第二个";
    name.dispatchEvent(new Event("input"));
    root.querySelector("kuling-actions").children[save ? 1 : 0].dispatchEvent(new Event("click"));
  };
  change(false);
  assert.equal(core.modelChoices(core.getSettings(app))[1].name, "y");
  change(true);
  assert.equal(core.modelChoices(core.getSettings(app))[1].name, "第二个");
  assert.equal(core.activeChoice(app).model, "x");
});

test("获取模型、档位映射、图片和 Responses 工具回传", async () => {
  const { app } = chatSetup();
  const item = core.profile("q", { name: "千问", images: true, context: "1M", output: "131K",
    levels: [{ tier: "xhigh", value: "max" }] });
  const provider = { id: "q", name: "甲", endpoint: "https://q.invalid/v1", mode: "cloud", keyId: "",
    models: ["q"], profiles: [item], protocol: "responses" };
  host.requestUrl = async input => {
    assert.equal(input.url, "https://q.invalid/v1/models");
    return { status: 200, json: { data: [{ id: "q" }] } };
  };
  assert.deepEqual(await core.availableModels(app, provider), ["q"]);
  core.saveProvider(app, provider);
  const key = core.activeChoice(app).value;
  assert.throws(() => core.setModelEffort(app, key, "high"));
  core.setModelEffort(app, key, "xhigh");
  const model = core.selectedModel(app);
  model.attachImage("data:image/png;base64,AA==");
  const calls = [];
  host.requestUrl = async input => {
    assert.equal(input.url, "https://q.invalid/v1/responses");
    calls.push(JSON.parse(input.body));
    return { status: 200, json: { output: calls.length === 1
      ? [{ type: "function_call", name: "read_note", call_id: "abc", arguments: "{}" }]
      : [{ type: "message", content: [{ type: "output_text", text: "完成" }] }] } };
  };
  const messages = [{ role: "user", content: "问题" }];
  const reply = await model.complete(messages);
  assert.equal(reply.tool_calls[0].id, "abc");
  messages.push(reply, { role: "tool", tool_call_id: "abc", content: "资料" });
  assert.equal((await model.complete(messages)).content, "完成");
  assert.equal(calls[1].input.at(-1).type, "function_call_output");
  assert.equal(calls[0].input[0].content[1].type, "input_image");
  assert.equal(calls[0].max_output_tokens, 131000);
  assert.equal(calls[0].reasoning.effort, "max");
  assert.equal(calls[0].model, "q");
  assert.throws(() => core.tokens("NaN"));
  assert.throws(() => core.checkProfile({ ...item, context: "12K" }));
});
