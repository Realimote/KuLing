import { MarkdownView, Notice, Plugin } from "obsidian";
import type { TFile, WorkspaceLeaf } from "obsidian";
import type { QuestionMode } from "./agent.ts";
import { AskModal } from "./ask-modal.ts";
import { chatType, ChatView, FilePicker, RetainModal } from "./chat-view.ts";
import { PendingDocuments } from "./cloud-parse.ts";
import { errorText } from "./common.ts";
import { ConversationStore } from "./conversations.ts";
import type { Conversation } from "./conversations.ts";
import { ImportModal } from "./import-modal.ts";
import { openRules } from "./importer.ts";
import { VaultLibrary } from "./library.ts";
import { captureNote, editorSnapshot } from "./note-editor.ts";
import type { NoteSnapshot } from "./note-editor.ts";
import { selectedModel } from "./model-settings.ts";
import { KuLingSettingsTab } from "./settings.ts";

export default class KuLing extends Plugin {
  private library!: VaultLibrary;
  private store!: ConversationStore;
  private importer?: ImportModal;
  private askModal?: AskModal;
  private unloaded = false;
  private timer?: number;
  private pending = new Map<TFile, Conversation>();
  private prompt?: RetainModal;
  private opening?: Promise<WorkspaceLeaf>;

  onload(): void {
    const { workspace, vault } = this.app;
    this.library = new VaultLibrary(this.app);
    this.store = new ConversationStore(this.app, this.library, () => this.renderChats());
    this.registerView(chatType, (leaf) => new ChatView(leaf, this.store, {
      pickFile: () => new FilePicker(this.app, (file) => void this.pickFile(file)).open(),
      follow: () => this.store.select(this.activeFile()),
      importFiles: () => this.openImporter(),
      refresh: () => this.renderChats(),
    }));
    workspace.onLayoutReady(() => {
      if (!this.unloaded && !this.store.current && workspace.getLeavesOfType(chatType).length) {
        this.store.select(this.activeFile());
      }
    });
    this.registerEvent(workspace.on("editor-menu", (menu, editor, info) => {
      if (info.file?.extension !== "md") return;
      const note = editorSnapshot(info.file, editor);
      menu.addItem((item) => item.setTitle("问问KuLing").setIcon("sparkles")
        .onClick(() => this.ask(note.file, note)));
    }));
    this.registerEvent(workspace.on("file-menu", (menu, target) => {
      const file = vault.getFileByPath(target.path);
      if (file?.extension !== "md") return;
      menu.addItem((item) => item.setTitle("问问KuLing").setIcon("sparkles")
        .onClick(() => this.ask(file)));
    }));
    this.registerEvent(workspace.on("active-leaf-change", (leaf) => {
      if (leaf?.view instanceof MarkdownView && leaf.view.file) this.activate(leaf.view.file);
      this.scheduleSync();
    }));
    this.registerEvent(workspace.on("file-open", (file) => {
      if (file?.extension === "md" && file === this.activeFile()) this.activate(file);
      this.scheduleSync();
    }));
    this.registerEvent(workspace.on("layout-change", () => this.scheduleSync()));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      this.library.invalidate(oldPath);
      this.library.invalidate(file.path);
      try {
        this.store.rename(oldPath, file.path);
      } catch {
        new Notice("无法更新本机对话路径，请检查可用空间。");
      }
      this.scheduleSync();
    }));
    this.registerEvent(vault.on("modify", (file) => this.library.invalidate(file.path)));
    this.registerEvent(vault.on("delete", (file) => {
      this.library.invalidate(file.path);
      this.scheduleSync();
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.library.invalidate(file.path)));
    this.addSettingTab(new KuLingSettingsTab(this.app, this, () => openRules(this.app), () => this.renderChats()));
    this.addRibbonIcon("sparkles", "库灵 KuLing", () => void this.openChat("ask"));
    this.addCommand({ id: "ask", name: "在当前笔记中询问", callback: () => void this.openChat("ask") });
    this.addCommand({
      id: "ask-selection", name: "问问KuLing",
      editorCallback: (editor, view) => {
        if (view.file) this.ask(view.file, editorSnapshot(view.file, editor));
      },
    });
    this.addCommand({
      id: "rewrite", name: "改写选区或当前小节",
      editorCallback: (_editor, view) => void this.openChat("rewrite", view.file),
    });
    this.addCommand({ id: "import-courses", name: "导入 PDF / PPTX 课件", callback: () => this.openImporter() });
    this.addCommand({
      id: "open-course-rules", name: "打开课件归档规则",
      callback: () => void openRules(this.app).catch((error: unknown) => new Notice(errorText(error))),
    });
  }

  onunload(): void {
    this.unloaded = true;
    window.clearTimeout(this.timer);
    this.prompt?.dismiss();
    this.askModal?.close();
    for (const page of this.store.pages.values()) page.stop();
    this.importer?.close();
  }

  private activeFile(): TFile | null {
    const workspace = this.app.workspace;
    const file = workspace.getActiveViewOfType(MarkdownView)?.file ?? workspace.getActiveFile();
    return file?.extension === "md" ? file : null;
  }

  private activate(file: TFile): void {
    if (!this.store.current && !this.app.workspace.getLeavesOfType(chatType).length) return;
    this.restorePending(file);
    this.store.follow(file);
  }

  private renderChats(): void {
    this.askModal?.models?.refresh();
    for (const leaf of this.app.workspace.getLeavesOfType(chatType)) {
      if (leaf.view instanceof ChatView) leaf.view.render();
    }
  }

  private ask(file: TFile, snapshot?: NoteSnapshot): void {
    if (this.unloaded || this.askModal) return;
    const selection = snapshot?.text.slice(snapshot.from, snapshot.to) ?? "";
    const modal = new AskModal(this.app, file, selection, async (question, image) => {
      if (this.app.vault.getFileByPath(file.path) !== file || (snapshot && snapshot.path !== file.path)) {
        throw new Error("笔记已移动或删除，请重新选择笔记。");
      }
      const page = this.store.pages.get(file);
      if (page?.running || page?.applying) throw new Error("这篇笔记的任务仍在进行，请稍后再提交。");
      const model = selectedModel(this.app);
      if (image) {
        if (!["image/png", "image/jpeg", "image/webp"].includes(image.type) || image.size > 8 * 1024 * 1024) {
          throw new Error("请选择不超过 8 MB 的 PNG、JPEG 或 WebP 图片。");
        }
        model.attachImage(await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("无法读取图片。"));
          reader.readAsDataURL(image);
        }));
      }
      if (!this.openFiles().has(file)) {
        await this.app.workspace.getLeaf("tab").openFile(file, { active: false });
      }
      // A file-menu question must not pick up an unrelated editor selection.
      const context = snapshot ?? await captureNote(this.app, file);
      const note = selection.trim() ? context : { ...context, to: context.from };
      if (this.unloaded || this.askModal !== modal) return;
      const { page: target } = await this.revealChat("ask", file, !snapshot && this.activeFile() !== file);
      if (this.unloaded || this.askModal !== modal) return;
      if (this.store.pages.get(file) !== target) throw new Error("笔记已关闭，请重新打开后提问。");
      void this.store.send(target, question, () => model, note, "ask");
    }, () => { this.askModal = undefined; }, () => this.renderChats());
    this.askModal = modal;
    modal.open();
  }

  private async revealChat(mode: QuestionMode, file: TFile | null, pin = false) {
    if (file) this.restorePending(file);
    const page = this.store.select(file, pin);
    page.mode = mode;
    this.opening ??= this.app.workspace.ensureSideLeaf(chatType, "right", { reveal: true })
      .finally(() => { this.opening = undefined; });
    const leaf = await this.opening;
    if (!(leaf.view instanceof ChatView) || !leaf.view.isMounted()) {
      throw new Error("无法加载 KuLing 侧栏，请重新启用插件。");
    }
    leaf.view.render();
    return { page, view: leaf.view };
  }

  private async openChat(mode: QuestionMode, file = this.activeFile()): Promise<void> {
    try {
      const { page, view } = await this.revealChat(mode, file);
      if (this.unloaded || this.store.current !== page) return;
      view.focusComposer();
    } catch (error) {
      new Notice(errorText(error));
    }
  }

  private openFiles(): Set<TFile> {
    const files = new Set<TFile>();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      // A deferred workspace tab has a file path but no MarkdownView yet.
      const path = leaf.getViewState().state?.file;
      const file = leaf.view instanceof MarkdownView ? leaf.view.file : null;
      const target = file ?? (typeof path === "string" ? this.app.vault.getFileByPath(path) : null);
      if (target) files.add(target);
    }
    return files;
  }

  private async pickFile(file: TFile): Promise<void> {
    try {
      if (!this.openFiles().has(file)) {
        await this.app.workspace.getLeaf("tab").openFile(file, { active: false });
      }
      if (this.unloaded) return;
      this.restorePending(file);
      this.store.select(file, true);
    } catch (error) {
      new Notice(errorText(error));
    }
  }

  private scheduleSync(): void {
    if (!this.store.current && !this.pending.size) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.syncFiles(), 150);
  }

  private syncFiles(): void {
    const open = this.openFiles();
    let changed = false;
    for (const file of this.pending.keys()) {
      if (open.has(file)) {
        this.restorePending(file);
        changed = true;
      }
    }
    for (const [file, page] of this.store.pages) {
      if (!file || open.has(file)) continue;
      this.store.close(page);
      changed = true;
      if (page.turns.length || page.draft.trim()) this.pending.set(file, page);
    }
    if (!this.store.current) {
      const active = this.activeFile();
      const fallback = [...this.store.pages.keys()].reverse().find((file) => file !== null);
      this.store.select(active && open.has(active) ? active : fallback ?? null);
    } else if (changed) this.renderChats();
    this.showPrompt();
  }

  private restorePending(file: TFile): void {
    const page = this.pending.get(file);
    if (!page) return;
    this.pending.delete(file);
    this.store.restore(page);
    if (this.prompt?.page === page) {
      this.prompt.dismiss();
      this.prompt = undefined;
      queueMicrotask(() => this.showPrompt());
    }
  }

  private showPrompt(): void {
    if (this.unloaded || this.prompt) return;
    const page = this.pending.values().next().value;
    if (!page?.file) return;
    const file = page.file;
    this.prompt = new RetainModal(this.app, page, (keep) => {
      this.store.retain(page, keep);
      this.pending.delete(file);
      this.prompt = undefined;
      queueMicrotask(() => this.showPrompt());
    });
    this.prompt.open();
  }

  private openImporter(): void {
    if (this.unloaded || this.importer) return;
    try {
      this.importer = new ImportModal(this.app, new PendingDocuments(this.app), () => { this.importer = undefined; });
      this.importer.open();
    } catch (error) {
      this.importer = undefined;
      new Notice(errorText(error));
    }
  }
}
