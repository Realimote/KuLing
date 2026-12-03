import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

class TFolder {
  constructor(path) { this.path = path; }
}
class MarkdownView {
  getMode() { return "source"; }
}
const host = {
  TFolder,
  MarkdownView,
  getFrontMatterInfo(raw) {
    const match = raw.match(/^---\n([\s\S]*?)\n---\n/);
    return { exists: Boolean(match), frontmatter: match?.[1] ?? "", contentStart: match?.[0].length ?? 0 };
  },
  parseYaml: JSON.parse,
  stringifyYaml: JSON.stringify,
};

const files = ["markdown", "search", "library", "agent", "note-editor", "course-rules", "documents", "cloud-parse", "importer", "model"];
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
