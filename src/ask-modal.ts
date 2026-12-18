import { Modal } from "obsidian";
import type { App, TFile } from "obsidian";
import { errorText } from "./common.ts";
import { ComposerResize, createGrip } from "./composer-resize.ts";
import { ModelControls } from "./model-controls.ts";

export class AskModal extends Modal {
  // Modal.open() owns "selection" and uses it to restore focus on close.
  readonly #selectedText: string;
  models?: ModelControls;
  #resize?: ComposerResize;

  constructor(
    app: App,
    private file: TFile,
    selectedText: string,
    private sendQuestion: (question: string, image?: File) => Promise<void>,
    private closed: () => void,
    private changed: () => void = () => {},
  ) {
    super(app);
    this.#selectedText = selectedText;
  }

  onOpen(): void {
    this.setTitle("问问KuLing");
    this.modalEl.classList.add("kuling-ask-modal");
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("kuling", "kuling-ask");
    root.createDiv({ cls: "kuling-context", text: this.file.path });
    const hasSelection = this.#selectedText.trim().length > 0;
    if (hasSelection) {
      root.createEl("strong", { text: "选中的文字" });
      root.createEl("blockquote", { text: this.#selectedText, cls: "kuling-selection" });
      if (this.#selectedText.length > 6000) {
        root.createEl("p", { cls: "kuling-context", text: "选区较长，提问时仅附带选区的前 6000 个字符。" });
      }
    } else {
      root.createEl("p", { cls: "kuling-context", text: "未选中文字，将针对这篇笔记提问。" });
    }

    root.createEl("strong", { text: "提示词" });
    const composer = root.createDiv({ cls: "kuling-composer" });
    const grip = createGrip(composer);
    const input = composer.createEl("textarea", { attr: {
      rows: "4", maxlength: "4000", "aria-label": "提示词",
      placeholder: hasSelection ? "例如，用一个例子解释这段话。" : "例如，概括这篇笔记的核心观点。",
    } });
    // The modal grows with its input. Limit against the viewport to avoid a resize loop.
    this.#resize = new ComposerResize(this.app, root.ownerDocument.documentElement, grip, input, true);
    const error = root.createDiv({ cls: "kuling-status kuling-problem", attr: { role: "alert" } });
    this.models = new ModelControls(this.app, root.createDiv({ cls: "kuling-model-row" }), this.changed, true);
    const image = root.createEl("input", { attr: { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "附加图片（可选）" } });
    this.models.bindImage(image);
    const buttons = root.createDiv({ cls: "kuling-actions" });
    const cancel = buttons.createEl("button", { text: "取消", attr: { type: "button" } });
    const submit = buttons.createEl("button", { text: "提交", cls: "mod-cta", attr: { type: "button" } });
    submit.disabled = true;
    cancel.addEventListener("click", () => this.close());
    input.addEventListener("input", () => { submit.disabled = !input.value.trim(); });
    submit.addEventListener("click", async () => {
      const question = input.value.trim();
      if (!question || submit.disabled) return;
      submit.disabled = cancel.disabled = input.disabled = true;
      error.textContent = "";
      try {
        await this.sendQuestion(question, image.hidden ? undefined : image.files?.[0]);
        this.close();
      } catch (cause) {
        error.textContent = errorText(cause);
        submit.disabled = cancel.disabled = input.disabled = false;
        input.focus();
      }
    });
    input.focus();
  }

  onClose(): void {
    this.#resize?.disconnect();
    this.#resize = undefined;
    this.models = undefined;
    this.contentEl.replaceChildren();
    this.closed();
  }
}
