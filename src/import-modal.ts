import { Modal, Notice } from "obsidian";
import type { App, TFile } from "obsidian";
import { errorText, sha256 } from "./common.ts";
import { getCloudPages, PendingDocuments, startCloudParse } from "./cloud-parse.ts";
import type { PendingDocument } from "./cloud-parse.ts";
import { documentKind, maxDocumentBytes, parseDocument } from "./documents.ts";
import { buildCatalog, draftImport, inboxFiles, knownHashes, occupiedPaths, planImport, writeImport } from "./importer.ts";
import type { ImportCatalog, ImportDraft, ImportPlan } from "./importer.ts";
import { parseKey, selectedModel } from "./model-settings.ts";

interface Incoming {
  name: string;
  size: number;
  read: () => Promise<ArrayBuffer>;
  saved?: PendingDocument;
}

interface DraftRow { draft: ImportDraft; target: string; }
const maxBatchBytes = 96 * 1024 * 1024;

export class ImportModal extends Modal {
  private controller = new AbortController();
  private busy = false;
  private status!: HTMLElement;
  private issues!: HTMLElement;
  private previews!: HTMLElement;
  private inbox!: HTMLElement;
  private recovery!: HTMLElement;
  private prepareButton!: HTMLButtonElement;
  private commitButton!: HTMLButtonElement;
  private override!: HTMLInputElement;
  private cloud!: HTMLInputElement;
  private refreshButton!: HTMLButtonElement;
  private picked: File[] = [];
  private checkedInbox = new Set<TFile>();
  private rows: DraftRow[] = [];
  private plans: ImportPlan[] = [];
  private previewRevision = 0;
  private catalog?: ImportCatalog;

  constructor(app: App, private pending: PendingDocuments, private finished: () => void) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("KuLing 导入课件");
    const root = this.contentEl;
    root.classList.add("kuling");
    root.replaceChildren();
    const file = root.createEl("input", { attr: {
      type: "file", multiple: "", accept: ".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "aria-label": "选择 PDF 和 PPTX",
    } });
    const filenames = root.createDiv({ cls: "kuling-context" });
    file.addEventListener("change", () => {
      this.picked = Array.from(file.files ?? []);
      filenames.textContent = this.picked.map((item) => item.name).join(" · ");
    });
    this.inbox = root.createEl("details", { cls: "kuling-inbox" });
    this.recovery = root.createDiv();
    const destination = root.createEl("label", { cls: "kuling-field", text: "整批归档目录" });
    this.override = destination.createEl("input", { attr: { type: "text", placeholder: "留空则按课程规则匹配" } });
    const mode = root.createEl("label", { cls: "kuling-inline" });
    this.cloud = mode.createEl("input", { attr: { type: "checkbox" } });
    mode.append("将选中的原件上传至 LlamaParse 解析扫描页或版面");
    const note = root.createEl("p", { cls: "kuling-context", text: "默认在本机提取文字。使用云端解析时，选中的整份课件将发送给 LlamaParse。" });
    note.id = "kuling-parse-mode";
    this.cloud.setAttribute("aria-describedby", note.id);
    const actions = root.createDiv({ cls: "kuling-actions" });
    this.prepareButton = actions.createEl("button", { cls: "mod-cta", text: "生成归档预览" });
    this.prepareButton.addEventListener("click", () => void this.prepare(this.incoming()));
    this.status = root.createDiv({ cls: "kuling-status", attr: { role: "status", "aria-live": "polite" } });
    this.issues = root.createDiv({ cls: "kuling-issues" });
    this.previews = root.createDiv({ cls: "kuling-previews" });
    const review = root.createDiv({ cls: "kuling-actions" });
    this.refreshButton = review.createEl("button", { text: "更新预览" });
    this.commitButton = review.createEl("button", { cls: "mod-cta", text: "确认归档" });
    this.refreshButton.addEventListener("click", () => void this.updatePreviews());
    this.commitButton.addEventListener("click", () => void this.commit());
    this.controls();
    void this.refreshInbox();
    void this.refreshRecovery();
  }

  onClose(): void {
    this.controller.abort();
    this.contentEl.replaceChildren();
    this.finished();
  }

  private controls(): void {
    this.prepareButton.disabled = this.busy;
    this.refreshButton.hidden = !this.rows.length;
    this.refreshButton.disabled = this.busy;
    this.commitButton.hidden = !this.rows.length;
    this.commitButton.disabled = this.busy || !this.plans.length;
  }

  private async refreshInbox(): Promise<void> {
    try {
      const { folder, files } = await inboxFiles(this.app);
      this.inbox.replaceChildren();
      this.inbox.createEl("summary", { text: `从 ${folder || "Vault"} 选择（${files.length}）` });
      for (const file of files) {
        const label = this.inbox.createEl("label", { cls: "kuling-inline" });
        const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
        checkbox.checked = this.checkedInbox.has(file);
        label.append(file.path);
        checkbox.addEventListener("change", () => checkbox.checked ? this.checkedInbox.add(file) : this.checkedInbox.delete(file));
      }
    } catch (error) {
      this.inbox.createEl("summary", { text: "读取收件箱失败" });
      this.inbox.createEl("p", { text: errorText(error) });
    }
  }

  private async refreshRecovery(): Promise<void> {
    try {
      const jobs = await this.pending.list();
      if (this.controller.signal.aborted) return;
      this.recovery.replaceChildren();
      if (!jobs.length) return;
      const details = this.recovery.createEl("details", { cls: "kuling-inbox" });
      details.createEl("summary", { text: `已提交的云端任务（${jobs.length}）` });
      for (const job of jobs) {
        const row = details.createDiv({ cls: "kuling-task" });
        row.createEl("span", { text: job.name });
        const resume = row.createEl("button", { text: "恢复" });
        const discard = row.createEl("button", { text: "移除本机记录" });
        resume.addEventListener("click", () => void this.prepare([{
          name: job.name, size: job.bytes.byteLength, read: async () => job.bytes, saved: job,
        }]));
        discard.addEventListener("click", async () => {
          if (this.busy) return;
          try {
            await this.pending.delete(job.hash);
            await this.refreshRecovery();
          } catch (error) {
            new Notice(errorText(error));
          }
        });
      }
    } catch {
      if (!this.controller.signal.aborted) this.recovery.textContent = "当前设备无法读取云端任务记录。";
    }
  }

  private incoming(): Incoming[] {
    return [
      ...this.picked.map((file) => ({ name: file.name, size: file.size, read: () => file.arrayBuffer() })),
      ...Array.from(this.checkedInbox, (file) => ({
        name: file.name, size: file.stat.size, read: () => this.app.vault.readBinary(file),
      })),
    ];
  }

  private issue(name: string, message: string): void {
    const line = this.issues.createEl("p");
    line.createEl("strong", { text: name });
    line.append(` · ${message}`);
  }

  private async prepare(files: Incoming[]): Promise<void> {
    if (this.busy) return;
    if (!files.length) {
      this.status.textContent = "请先选择 PDF 或 PPTX。";
      return;
    }
    if (files.filter((item) => item.size <= maxDocumentBytes).reduce((total, item) => total + item.size, 0) > maxBatchBytes) {
      this.status.textContent = "这批课件超过 96 MiB，请分批导入。";
      return;
    }
    this.busy = true;
    this.controls();
    this.issues.replaceChildren();
    const signal = this.controller.signal;
    try {
      const override = this.override.value;
      const cloud = this.cloud.checked;
      const key = cloud || files.some((file) => file.saved) ? parseKey(this.app) : "";
      const model = selectedModel(this.app);
      this.catalog = await buildCatalog(this.app);
      const used = await knownHashes(this.app);
      this.rows = [];
      this.plans = [];
      this.previews.replaceChildren();
      for (const [index, file] of files.entries()) {
        signal.throwIfAborted();
        const report = (message: string) => { this.status.textContent = `${index + 1}/${files.length} · ${file.name} · ${message}`; };
        try {
          const kind = documentKind(file.name);
          if (!kind) throw new Error("只支持 PDF 和 PPTX。");
          if (!file.size || file.size > maxDocumentBytes) throw new Error("请选择小于 32 MiB 的非空课件。");
          report("正在读取");
          const bytes = await file.read();
          if (!bytes.byteLength || bytes.byteLength > maxDocumentBytes) throw new Error("请选择小于 32 MiB 的非空课件。");
          const hash = file.saved?.hash ?? await sha256(bytes);
          const previous = used.get(hash);
          if (previous) {
            this.issue(file.name, `已处理相同内容 · ${previous}`);
            continue;
          }
          const document = { name: file.name, bytes, hash, kind };
          report(cloud || file.saved ? "正在等待版面解析" : "正在提取文字");
          const job = file.saved ?? (cloud ? await startCloudParse(document, key, this.pending, signal) : undefined);
          const pages = job ? await getCloudPages(job, key, signal) : await parseDocument(kind, bytes, signal);
          const draft = await draftImport(document, pages, model, this.catalog, override, Boolean(job), signal, report);
          used.set(hash, "本批课件");
          this.rows.push({ draft, target: draft.route.folder === "" ? "/" : draft.route.folder ?? "" });
        } catch (error) {
          if (signal.aborted) throw error;
          this.issue(file.name, errorText(error));
        }
      }
      if (!signal.aborted) {
        await this.renderPreviews();
        this.status.textContent = this.rows.length ? `生成了 ${this.rows.length} 份草稿。` : "这批课件没有生成可归档的草稿。";
      }
    } catch (error) {
      if (!signal.aborted) this.status.textContent = errorText(error);
    } finally {
      this.busy = false;
      this.controls();
      if (!signal.aborted) void this.refreshRecovery();
    }
  }

  private async updatePreviews(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.controls();
    try {
      this.catalog = await buildCatalog(this.app);
      await this.renderPreviews();
      this.status.textContent = this.plans.length ? "预览已更新。" : "请先为草稿选择有效的目录。";
    } catch (error) {
      this.status.textContent = errorText(error);
    } finally {
      this.busy = false;
      this.controls();
    }
  }

  private async renderPreviews(): Promise<void> {
    const catalog = this.catalog;
    if (!catalog) return;
    this.plans = [];
    const revision = this.previewRevision;
    const plans: ImportPlan[] = [];
    this.previews.replaceChildren();
    const occupied = occupiedPaths(this.app);
    for (const row of this.rows) {
      if (this.controller.signal.aborted) return;
      const { draft } = row;
      const card = this.previews.createEl("section", { cls: "kuling-card" });
      card.createEl("h3", { text: draft.name });
      card.createEl("p", { cls: "kuling-context", text: draft.route.reason });
      const label = card.createEl("label", { cls: "kuling-field", text: "归档目录" });
      const input = label.createEl("input", { attr: { type: "text", placeholder: "输入目录路径，/ 表示 Vault 根目录" } });
      input.value = row.target;
      const changed = () => {
        row.target = input.value;
        this.previewRevision++;
        this.plans = [];
        this.controls();
        this.status.textContent = "目录已修改，请更新预览。";
      };
      input.addEventListener("input", changed);
      const candidates = Array.from(new Set([...draft.route.candidates, ...catalog.folders]));
      if (candidates.length) {
        const select = card.createEl("select", { attr: { "aria-label": "选择现有目录" } });
        select.createEl("option", { text: "选择现有目录", value: "" });
        for (const candidate of candidates) select.createEl("option", { text: candidate || "/", value: candidate || "/" });
        select.addEventListener("change", () => {
          if (!select.value) return;
          input.value = select.value;
          changed();
        });
      }
      if (!row.target.trim()) {
        const draftPreview = card.createEl("details");
        draftPreview.createEl("summary", { text: "查看笔记草稿" });
        draftPreview.createEl("pre", { text: draft.summary, cls: "kuling-text" });
        continue;
      }
      try {
        const plan = await planImport(this.app, draft, row.target, catalog.rules, occupied);
        plans.push(plan);
        card.createEl("p", { text: plan.path, cls: "kuling-context" });
        const details = card.createEl("details");
        details.createEl("summary", { text: "预览 Markdown 和出处" });
        details.createEl("pre", { text: plan.markdown, cls: "kuling-text" });
      } catch (error) {
        card.createEl("p", { text: errorText(error), cls: "kuling-status" });
      }
    }
    if (revision === this.previewRevision) this.plans = plans;
    if (this.rows.length) this.commitButton.textContent = `确认归档 ${this.plans.length} 份`;
  }

  private async commit(): Promise<void> {
    if (this.busy || !this.plans.length) return;
    this.busy = true;
    this.controls();
    const plans = this.plans.slice();
    let written = 0;
    try {
      const hashes = await knownHashes(this.app);
      for (const plan of plans) {
        if (this.controller.signal.aborted) break;
        try {
          const existing = hashes.get(plan.draft.hash);
          const path = existing ?? await writeImport(this.app, plan);
          if (!existing) written++;
          hashes.set(plan.draft.hash, path);
          this.rows = this.rows.filter((row) => row.draft !== plan.draft);
          this.issue(plan.draft.name, existing ? `已存在 · ${path}` : `已归档 · ${path}`);
          if (plan.draft.pending) await this.pending.delete(plan.draft.hash);
        } catch (error) {
          this.issue(plan.draft.name, errorText(error));
        }
      }
      if (!this.controller.signal.aborted) {
        await this.renderPreviews();
        this.status.textContent = `已写入 ${written} 篇笔记。`;
        void this.refreshRecovery();
      }
    } catch (error) {
      this.status.textContent = errorText(error);
    } finally {
      this.busy = false;
      this.controls();
    }
  }
}
