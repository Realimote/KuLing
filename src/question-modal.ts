import { Modal, Notice } from "obsidian";
import type { App } from "obsidian";
import { askVault } from "./agent.ts";
import type { Answer } from "./agent.ts";
import { errorText } from "./common.ts";
import type { VaultLibrary } from "./library.ts";
import { editRange, makePatch, noteTarget } from "./markdown.ts";
import type { TextPatch } from "./markdown.ts";
import { applyNotePatch } from "./note-editor.ts";
import type { NoteSnapshot } from "./note-editor.ts";
import { selectedModel } from "./settings.ts";

export type QuestionMode = "ask" | "insert" | "rewrite";

export class QuestionModal extends Modal {
  private controller = new AbortController();

  constructor(
    app: App, private library: VaultLibrary, private note: NoteSnapshot | undefined,
    private initial: QuestionMode, private onImport: () => void, private finished: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("库灵 KuLing");
    const root = this.contentEl;
    root.classList.add("kuling");
    root.replaceChildren();
    const description = root.createEl("p", { cls: "kuling-context", text: this.note?.path ?? "搜索当前 Vault" });
    if (this.note && this.note.to > this.note.from) {
      description.append(` · 已选中 ${this.note.to - this.note.from} 个字符`);
    }
    const form = root.createEl("form", { cls: "kuling-form" });
    const mode = form.createEl("select", { attr: { "aria-label": "操作" } });
    mode.createEl("option", { value: "ask", text: "问答" });
    if (this.note) {
      mode.createEl("option", { value: "insert", text: "插入到笔记" });
      if (this.note.editor) mode.createEl("option", { value: "rewrite", text: "改写选区或小节" });
    }
    mode.value = Array.from(mode.options).some((option) => option.value === this.initial) ? this.initial : "ask";
    const textarea = form.createEl("textarea", { attr: { placeholder: "想了解什么？", "aria-label": "向 KuLing 提问", rows: "4", maxlength: "4000", required: "" } });
    const actions = form.createDiv({ cls: "kuling-actions" });
    const submit = actions.createEl("button", { cls: "mod-cta", text: "发送", attr: { type: "submit" } });
    const importButton = actions.createEl("button", { text: "导入课件", attr: { type: "button" } });
    importButton.addEventListener("click", () => {
      this.close();
      this.onImport();
    });
    const status = root.createDiv({ cls: "kuling-status", attr: { role: "status", "aria-live": "polite" } });
    const output = root.createDiv({ cls: "kuling-output" });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const question = textarea.value.trim();
      if (!question || submit.disabled) return;
      void this.respond(question, mode.value as QuestionMode, status, output, submit, mode);
    });
  }

  onClose(): void {
    this.controller.abort();
    this.contentEl.replaceChildren();
    this.finished();
  }

  private async respond(
    question: string, mode: QuestionMode, status: HTMLElement, output: HTMLElement,
    submit: HTMLButtonElement, select: HTMLSelectElement,
  ): Promise<void> {
    submit.disabled = select.disabled = true;
    output.replaceChildren();
    status.textContent = "正在查找笔记并生成回答…";
    const signal = this.controller.signal;
    try {
      const note = this.note;
      const range = note && mode !== "ask" ? editRange(note.text, note.from, note.to, mode) : undefined;
      const answer = await askVault(selectedModel(this.app), this.library, question, note, mode, range, signal);
      if (signal.aborted) return;
      if (!answer.text) throw new Error("模型没有返回可用正文。");
      status.textContent = "";
      if (range && note) {
        const text = answer.text.replace(/\[(S\d+)\](?!\()/g, (marker: string, id: string) => {
          const source = answer.sources.find((item) => item.id === id);
          return source ? `[[${noteTarget(source.path, source.heading)}|${id}]]` : marker;
        });
        const eol = note.text.includes("\r\n") ? "\r\n" : "\n";
        const patch = makePatch(note.text, range.from, range.to, text.replace(/\r?\n/g, eol));
        this.showPatch(output, status, note, patch);
      } else {
        output.createDiv({ cls: "kuling-text", text: answer.text });
        this.showSources(output, answer);
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = errorText(error);
    } finally {
      submit.disabled = select.disabled = false;
    }
  }

  private showSources(output: HTMLElement, answer: Answer): void {
    if (!answer.sources.length) return;
    output.createEl("h3", { text: "笔记来源" });
    const list = output.createEl("ul", { cls: "kuling-sources" });
    for (const source of answer.sources) {
      const label = `[${source.id}] ${source.path}${source.heading ? ` › ${source.heading}` : ""}`;
      const button = list.createEl("li").createEl("button", { text: label, cls: "kuling-link" });
      button.addEventListener("click", () => {
        const target = noteTarget(source.path, source.heading);
        this.close();
        this.app.workspace.openLinkText(target, this.note?.path ?? "", true).catch((error: unknown) => new Notice(errorText(error)));
      });
    }
  }

  private showPatch(output: HTMLElement, status: HTMLElement, note: NoteSnapshot, patch: TextPatch): void {
    output.createEl("h3", { text: "修改预览" });
    const line = note.text.slice(0, patch.from).split("\n").length;
    output.createEl("p", { text: `第 ${line} 行 · ${patch.before ? "替换" : "插入"}`, cls: "kuling-context" });
    if (patch.before) output.createEl("pre", { text: patch.before, cls: "kuling-text kuling-removal", attr: { "aria-label": "原文" } });
    output.createEl("pre", { text: patch.after, cls: "kuling-text kuling-addition", attr: { "aria-label": "拟写入内容" } });
    const apply = output.createEl("button", { text: "应用修改", cls: "mod-cta" });
    apply.addEventListener("click", async () => {
      apply.disabled = true;
      try {
        await applyNotePatch(this.app, note, patch);
        new Notice("KuLing 已修改笔记。");
        this.close();
      } catch (error) {
        status.textContent = errorText(error);
        apply.disabled = false;
      }
    });
  }
}
