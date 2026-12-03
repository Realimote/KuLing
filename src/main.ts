import { Notice, Plugin } from "obsidian";
import type { Editor, TFile } from "obsidian";
import { errorText } from "./common.ts";
import { PendingDocuments } from "./cloud-parse.ts";
import { ImportModal } from "./import-modal.ts";
import { openRules } from "./importer.ts";
import { VaultLibrary } from "./library.ts";
import { captureNote } from "./note-editor.ts";
import { QuestionModal } from "./question-modal.ts";
import type { QuestionMode } from "./question-modal.ts";
import { KuLingSettingsTab } from "./settings.ts";

export default class KuLing extends Plugin {
  private library!: VaultLibrary;
  private importer?: ImportModal;
  private question?: QuestionModal;
  private unloaded = false;

  onload(): void {
    this.library = new VaultLibrary(this.app);
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      this.library.invalidate(oldPath);
      this.library.invalidate(file.path);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => this.library.invalidate(file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.library.invalidate(file.path)));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.library.invalidate(file.path)));
    this.addSettingTab(new KuLingSettingsTab(this.app, this, () => openRules(this.app)));
    this.addRibbonIcon("sparkles", "库灵 KuLing", () => void this.openQuestion("ask"));
    this.addCommand({ id: "ask", name: "在当前笔记中询问", callback: () => void this.openQuestion("ask") });
    this.addCommand({
      id: "rewrite", name: "改写选区或当前小节",
      editorCallback: (editor, view) => void this.openQuestion("rewrite", view.file, editor),
    });
    this.addCommand({ id: "import-courses", name: "导入 PDF / PPTX 课件", callback: () => this.openImporter() });
    this.addCommand({
      id: "open-course-rules", name: "打开课件归档规则",
      callback: () => void openRules(this.app).catch((error: unknown) => new Notice(errorText(error))),
    });
  }

  onunload(): void {
    this.unloaded = true;
    this.question?.close();
    this.importer?.close();
  }

  private async openQuestion(mode: QuestionMode, file?: TFile | null, editor?: Editor): Promise<void> {
    try {
      const note = await captureNote(this.app, file, editor);
      if (this.unloaded) return;
      this.question?.close();
      this.question = new QuestionModal(this.app, this.library, note, mode, () => this.openImporter(),
        () => { this.question = undefined; });
      this.question.open();
    } catch (error) {
      new Notice(errorText(error));
    }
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
