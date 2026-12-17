import { Component, FuzzySuggestModal, ItemView, MarkdownRenderer, Modal, Notice, setIcon } from "obsidian";
import type { App, TFile, WorkspaceLeaf } from "obsidian";
import type { QuestionMode } from "./agent.ts";
import { errorText } from "./common.ts";
import { ComposerResize, createGrip } from "./composer-resize.ts";
import type { Conversation, ConversationStore, Turn } from "./conversations.ts";
import { noteTarget } from "./markdown.ts";
import { chooseModel, getSettings, modelChoices, selectedModel } from "./model-settings.ts";

export const chatType = "kuling-chat";

// Model replies can contain examples of embeds and executable plugin blocks.
// Display those as text without altering the original answer stored in history.
export function answerMarkdown(markdown: string): string {
  let fence = "";
  return markdown.split("\n").map((line) => {
    const marker = line.match(/^([\s>]*)(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[2].startsWith(fence) && !marker[3].trim()) fence = "";
      return line;
    }
    if (marker) {
      fence = marker[2];
      const language = marker[3].trim();
      return /^(?:dataview(?:js)?|query|tasks|tracker|button|meta-bind(?:-js-view)?|js-engine|mermaid)\b/i.test(language)
        ? marker[1] + marker[2] : line;
    }
    return line.replace(/`[^`]*`|!(?=\[)|<(?=\/?[a-z][\w-]*(?:\s|\/?>))/gi, (token) =>
      token === "!" ? "&#33;" : token === "<" ? "&lt;" : token);
  }).join("\n");
}

export class FilePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private choose: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("按文件名或路径选择笔记");
  }

  getItems(): TFile[] { return this.app.vault.getMarkdownFiles(); }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

export class RetainModal extends Modal {
  private decided = false;

  constructor(app: App, readonly page: Conversation, private decide: (keep: boolean) => void) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("保留这篇笔记的对话？");
    const root = this.contentEl;
    root.replaceChildren();
    root.createEl("p", { text: this.page.file?.path, cls: "kuling-context" });
    root.createEl("p", { text: "保留后，重开笔记可在本机继续对话。选择丢弃会清除这篇笔记已保留的记录。按 Esc 或关闭此窗口默认保留。" });
    const actions = root.createDiv({ cls: "kuling-actions" });
    for (const keep of [false, true]) {
      const button = actions.createEl("button", { text: keep ? "保留对话" : "丢弃对话", cls: keep ? "mod-cta" : "mod-warning" });
      button.addEventListener("click", () => {
        try {
          this.decide(keep);
          this.dismiss();
        } catch {
          new Notice("无法更新本机对话存储，请检查可用空间后重试。");
        }
      });
    }
    actions.querySelector<HTMLButtonElement>("button.mod-cta")?.focus();
  }

  dismiss(): void {
    this.decided = true;
    this.close();
  }

  onClose(): void {
    if (!this.decided) {
      // Escape has the same non-destructive behavior as the primary action.
      try {
        this.decide(true);
      } catch {
        new Notice("无法保留对话，请检查本机存储空间。");
        queueMicrotask(() => { if (!this.decided) this.open(); });
      }
    }
  }
}

interface ChatActions {
  pickFile: () => void;
  follow: () => void;
  importFiles: () => void;
  refresh: () => void;
}

function iconButton(parent: HTMLElement, icon: string, label: string, action: () => void): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "clickable-icon kuling-icon", attr: { type: "button", "aria-label": label },
  });
  setIcon(button, icon);
  button.addEventListener("click", action);
  return button;
}

export class ChatView extends ItemView {
  private tabs!: HTMLElement;
  private context!: HTMLElement;
  private follow!: HTMLButtonElement;
  private log!: HTMLElement;
  private mode!: HTMLSelectElement;
  private modelSelect!: HTMLSelectElement;
  private modelOptions = "";
  private input!: HTMLTextAreaElement;
  private send!: HTMLButtonElement;
  private status!: HTMLElement;
  private displayed?: Conversation;
  private expanded = new WeakSet<Turn>();
  private chatMounted = false;
  private composerResize?: ComposerResize;
  private markdownOwner?: Component;
  private answerNodes = new Map<Turn, HTMLElement>();
  private renderedPath = "";
  private followBottom = true;

  constructor(leaf: WorkspaceLeaf, private store: ConversationStore, private actions: ChatActions) {
    super(leaf);
  }

  getViewType(): string { return chatType; }
  getDisplayText(): string { return "库灵 KuLing"; }
  getIcon(): string { return "sparkles"; }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("kuling", "kuling-chat");
    const bar = root.createDiv({ cls: "kuling-bar" });
    this.tabs = bar.createDiv({ cls: "kuling-tabs", attr: { "aria-label": "笔记对话" } });
    iconButton(bar, "file-plus-2", "选择笔记并固定对话", this.actions.pickFile);
    const target = root.createDiv({ cls: "kuling-bar kuling-target" });
    this.context = target.createEl("span", { cls: "kuling-context" });
    this.follow = iconButton(target, "pin", "固定当前对话", () => {
      if (this.store.pinned) this.actions.follow();
      else if (this.store.current?.file) this.store.select(this.store.current.file, true);
    });
    this.log = root.createDiv({ cls: "kuling-log", attr: { role: "log", "aria-label": "对话记录" } });
    this.log.addEventListener("scroll", () => {
      this.followBottom = this.log.scrollHeight - this.log.clientHeight - this.log.scrollTop < 56;
    });
    this.log.addEventListener("click", (event) => {
      const anchor = (event.target as Element).closest?.(".kuling-answer a.internal-link");
      const link = anchor?.getAttribute("data-href");
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      const path = link.split("#", 1)[0] || this.renderedPath;
      if (!path || !this.app.metadataCache.getFirstLinkpathDest(path, this.renderedPath)) {
        new Notice("未找到对应的笔记。");
        return;
      }
      void this.app.workspace.openLinkText(link, this.renderedPath, true)
        .catch((error: unknown) => new Notice(errorText(error)));
    });
    this.status = root.createDiv({ cls: "kuling-status", attr: { role: "status" } });
    const form = root.createEl("form", { cls: "kuling-composer" });
    const grip = createGrip(form);
    this.input = form.createEl("textarea", { attr: {
      rows: "3", maxlength: "4000", "aria-label": "向 KuLing 提问", placeholder: "提问或追问，Shift + Enter 换行",
    } });
    this.composerResize = new ComposerResize(this.app, root, grip, this.input);
    const controls = form.createDiv({ cls: "kuling-controls" });
    const attach = iconButton(controls, "paperclip", "导入文件", this.actions.importFiles);
    attach.createEl("span", { text: "导入文件" });
    this.mode = controls.createEl("select", { cls: "kuling-mode dropdown", attr: { "aria-label": "操作" } });
    for (const [value, text] of [["ask", "问答"], ["insert", "插入至笔记"], ["rewrite", "改写选区或小节"]]) {
      this.mode.createEl("option", { text, attr: { value } });
    }
    this.modelSelect = controls.createEl("select", { cls: "kuling-model dropdown", attr: { "aria-label": "切换模型" } });
    this.modelOptions = "";
    this.modelSelect.addEventListener("change", () => {
      try {
        chooseModel(this.app, this.modelSelect.value);
      } catch (error) {
        new Notice(errorText(error));
      }
      this.actions.refresh();
    });
    this.send = controls.createEl("button", { cls: "mod-cta kuling-send", text: "发送", attr: { type: "submit" } });
    this.input.addEventListener("input", () => {
      if (this.displayed) this.displayed.draft = this.input.value;
    });
    this.mode.addEventListener("change", () => {
      if (this.displayed) this.displayed.mode = this.mode.value as QuestionMode;
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!this.displayed?.running) this.submit();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const page = this.displayed;
      if (page?.running) {
        page.stop();
        this.actions.refresh();
      } else this.submit();
    });
    this.chatMounted = true;
    this.render();
  }

  async onClose(): Promise<void> {
    this.chatMounted = false;
    this.composerResize?.disconnect();
    this.composerResize = undefined;
    this.clearAnswers();
    this.displayed = undefined;
    this.contentEl.replaceChildren();
  }

  isMounted(): boolean { return this.chatMounted && this.contentEl.contains(this.input); }
  focusComposer(): void { this.input.focus(); }

  private submit(): void {
    const page = this.displayed;
    const message = this.input.value.trim();
    if (!page || page.running || page.applying || !message) return;
    page.draft = this.input.value = "";
    void this.store.send(page, message, () => selectedModel(this.app));
    this.input.focus();
  }

  private refreshModels(): void {
    const settings = getSettings(this.app);
    const choices = modelChoices(settings);
    const active = choices.find((choice) => choice.value === settings.active);
    const signature = JSON.stringify([Boolean(active), choices.map(({ value, label }) => [value, label])]);
    if (signature !== this.modelOptions) {
      this.modelOptions = signature;
      this.modelSelect.replaceChildren();
      if (!active) {
        const option = this.modelSelect.createEl("option", { text: choices.length ? "选择模型" : "未配置模型", attr: { value: "" } });
        option.disabled = true;
      }
      const counts = new Map<string, number>();
      for (const { model } of choices) counts.set(model, (counts.get(model) ?? 0) + 1);
      const groups = new Map<string, HTMLOptGroupElement>();
      for (const { provider, model, value } of choices) {
        let group = groups.get(provider.id);
        if (!group) {
          group = this.modelSelect.createEl("optgroup", { attr: { label: provider.name } });
          groups.set(provider.id, group);
        }
        const text = counts.get(model) === 1 ? model : model + " · " + provider.name;
        group.createEl("option", { text, attr: { value } });
      }
    }
    this.modelSelect.value = active?.value ?? "";
    this.modelSelect.disabled = !choices.length;
    this.modelSelect.setAttribute("aria-label", active ? "切换模型 · " + active.label : "在 KuLing 设置中添加厂商并选择模型");
  }

  render(): void {
    if (!this.chatMounted) return;
    const page = this.store.current;
    const switched = this.displayed !== page;
    const scroll = this.log.scrollTop;
    this.followBottom = switched || this.log.scrollHeight - this.log.clientHeight - scroll < 56;
    const path = page?.file?.path ?? "";
    if (switched || this.renderedPath !== path) this.clearAnswers();
    this.renderedPath = path;
    this.displayed = page;
    const tabScroll = this.tabs.scrollLeft;
    this.tabs.replaceChildren();
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const chat of this.store.pages.values()) {
      if (!chat.file) continue;
      if (names.has(chat.file.basename)) repeated.add(chat.file.basename);
      names.add(chat.file.basename);
    }
    for (const chat of this.store.pages.values()) {
      const file = chat.file;
      const title = file?.path ?? "全库问答";
      const label = file && !repeated.has(file.basename) ? file.basename : title;
      const tab = this.tabs.createEl("button", {
        cls: "kuling-tab", text: label, attr: { "aria-pressed": String(chat === page) },
      });
      tab.classList.toggle("is-working", Boolean(chat.running));
      tab.addEventListener("click", () => this.store.select(file, this.store.pinned));
    }
    if (switched) this.tabs.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    else this.tabs.scrollLeft = tabScroll;
    this.context.textContent = page?.file?.path ?? "全库问答";
    const label = this.store.pinned ? "已固定，点击跟随当前笔记" : "跟随当前笔记，点击固定";
    this.follow.setAttribute("aria-label", label);
    this.follow.setAttribute("aria-pressed", String(this.store.pinned));
    this.follow.disabled = !page?.file;
    this.mode.disabled = !page?.file;
    this.mode.value = page?.mode ?? "ask";
    this.refreshModels();
    if (switched) this.input.value = page?.draft ?? "";
    this.send.textContent = page?.running ? "停止" : "发送";
    this.send.disabled = !page || page.applying;
    this.status.textContent = page?.error ?? "";
    this.log.replaceChildren();
    if (!page?.turns.length) {
      const empty = this.log.createDiv({ cls: "kuling-empty" });
      setIcon(empty.createEl("span"), "sparkles");
      empty.createEl("p", { text: page?.file ? "在下方输入问题，或在笔记中右键选择「问问KuLing」。" : "打开笔记或选择文件，开始对话。" });
    }
    if (page) {
      for (const turn of page.turns) this.renderTurn(page, turn);
    }
    this.log.scrollTop = this.followBottom ? this.log.scrollHeight : scroll;
  }

  private clearAnswers(): void {
    if (this.markdownOwner) this.removeChild(this.markdownOwner);
    this.markdownOwner = undefined;
    this.answerNodes.clear();
  }

  private renderAnswer(parent: HTMLElement, turn: Turn): void {
    // Progress updates rebuild the log. Reuse completed answers and their render children.
    const existing = this.answerNodes.get(turn);
    if (existing) {
      parent.appendChild(existing);
      return;
    }
    const body = parent.createDiv({ cls: "kuling-answer markdown-rendered" });
    this.answerNodes.set(turn, body);
    const owner = this.markdownOwner ??= this.addChild(new Component());
    void this.renderMarkdown(body, turn, owner);
  }

  private async renderMarkdown(body: HTMLElement, turn: Turn, owner: Component): Promise<void> {
    try {
      await MarkdownRenderer.render(this.app, answerMarkdown(turn.answer), body, this.renderedPath, owner);
    } catch {
      body.classList.add("kuling-plain");
      body.textContent = turn.answer;
    }
    if (this.markdownOwner === owner && this.followBottom) this.log.scrollTop = this.log.scrollHeight;
  }

  private renderTurn(page: Conversation, turn: Turn): void {
    const row = this.log.createEl("article", { cls: "kuling-turn" });
    const question = row.createDiv({ cls: "kuling-question" });
    if (turn.selection) question.createEl("blockquote", { text: turn.selection, cls: "kuling-selection" });
    question.createDiv({ text: turn.question });
    const response = row.createDiv({ cls: "kuling-response" });
    if (turn.modelLabel) response.createDiv({ cls: "kuling-model-label", text: turn.modelLabel });
    const running = page.running && page.turns.at(-1) === turn;
    if (turn.steps.length || running) {
      const details = response.createEl("details", { cls: "kuling-steps" });
      details.createEl("summary", { text: running ? turn.steps.at(-1) ?? "正在读取笔记…" : `处理记录 · ${turn.steps.length} 步` });
      details.open = Boolean(running) || this.expanded.has(turn);
      if (!running) details.addEventListener("toggle", () => {
        if (details.open) this.expanded.add(turn);
        else this.expanded.delete(turn);
      });
      const list = details.createEl("ol");
      for (const step of turn.steps) list.createEl("li", { text: step });
    }
    if (turn.error) {
      response.createEl("p", { text: turn.error, cls: "kuling-problem" });
      const retry = response.createEl("button", { text: "重新编辑问题" });
      retry.addEventListener("click", () => {
        this.input.value = page.draft = turn.question;
        this.mode.value = page.mode = turn.mode;
        this.input.focus();
      });
      return;
    }
    if (!turn.answer) return;
    if (page.preview?.turn === turn) this.renderPreview(response, page);
    else {
      if (turn.mode !== "ask") response.createEl("small", { text: turn.applied ? "已应用修改" : "修改建议" });
      this.renderAnswer(response, turn);
    }
    for (const source of turn.sources) {
      const label = `[${source.id}] ${source.path}${source.heading ? " › " + source.heading : ""}`;
      const button = response.createEl("button", { text: label, cls: "kuling-link" });
      button.addEventListener("click", () => {
        if (!this.app.vault.getFileByPath(source.path)) {
          new Notice("来源笔记已移动或删除。");
          return;
        }
        const target = noteTarget(source.path, source.heading);
        this.app.workspace.openLinkText(target, page.file?.path ?? "", true).catch((error: unknown) => new Notice(errorText(error)));
      });
    }
  }

  private renderPreview(row: HTMLElement, page: Conversation): void {
    if (!page.preview) return;
    const { note, patch } = page.preview;
    const line = note.text.slice(0, patch.from).split("\n").length;
    row.createEl("p", { text: `${note.path} · 第 ${line} 行 · ${patch.before ? "替换" : "插入"}`, cls: "kuling-context" });
    if (patch.before) row.createEl("pre", { text: patch.before, cls: "kuling-text kuling-removal", attr: { "aria-label": "原文" } });
    row.createEl("pre", { text: patch.after, cls: "kuling-text kuling-addition", attr: { "aria-label": "拟写入内容" } });
    const apply = row.createEl("button", { text: "应用修改", cls: "mod-cta" });
    apply.disabled = page.applying || Boolean(page.running);
    apply.addEventListener("click", () => void this.store.apply(page));
  }
}
