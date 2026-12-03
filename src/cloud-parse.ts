import type { App } from "obsidian";
import { asRecord, asString, delay } from "./common.ts";
import type { DocumentKind, DocumentPage } from "./documents.ts";
import { requestJson } from "./model.ts";

const origin = "https://api.cloud.llamaindex.ai";

export interface PendingDocument {
  hash: string;
  name: string;
  kind: DocumentKind;
  bytes: ArrayBuffer;
  job: string;
}

export class PendingDocuments {
  private vaultId: string;

  constructor(app: App) {
    const storageKey = "kuling-pending-vault-id";
    this.vaultId = asString(app.loadLocalStorage(storageKey));
    if (!this.vaultId) {
      this.vaultId = globalThis.crypto.randomUUID();
      app.saveLocalStorage(storageKey, this.vaultId);
    }
  }

  private async access<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("kuling-imports", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("documents");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("无法访问当前设备保存的解析任务。"));
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction("documents", mode);
        const request = run(transaction.objectStore("documents"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(new Error("无法保存或读取当前设备的解析任务。"));
      });
    } finally {
      db.close();
    }
  }

  list(): Promise<PendingDocument[]> {
    const prefix = `${this.vaultId}/`;
    return this.access("readonly", (store) => store.getAll(IDBKeyRange.bound(prefix, prefix + "\uffff")));
  }

  get(hash: string): Promise<PendingDocument | undefined> {
    return this.access("readonly", (store) => store.get(`${this.vaultId}/${hash}`));
  }

  async put(document: PendingDocument): Promise<void> {
    await this.access("readwrite", (store) => store.put(document, `${this.vaultId}/${document.hash}`));
  }

  async delete(hash: string): Promise<void> {
    await this.access("readwrite", (store) => store.delete(`${this.vaultId}/${hash}`));
  }
}

export async function startCloudParse(
  doc: Omit<PendingDocument, "job">,
  key: string,
  pending: PendingDocuments,
  signal: AbortSignal,
): Promise<PendingDocument> {
  const previous = await pending.get(doc.hash);
  if (previous) return previous;
  signal.throwIfAborted();
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
  const form = new FormData();
  form.set("purpose", "parse");
  const type = doc.kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  form.set("file", new Blob([doc.bytes], { type }), doc.name);
  const request = new Response(form);
  const file = await requestJson({
    url: `${origin}/api/v1/beta/files`,
    method: "POST",
    headers,
    contentType: request.headers.get("content-type") ?? undefined,
    body: await request.arrayBuffer(),
  }, "LlamaParse");
  if (!asString(file.id)) throw new Error("LlamaParse 没有返回上传文件的标识。");
  const result = await requestJson({
    url: `${origin}/api/v2/parse`,
    method: "POST",
    headers,
    contentType: "application/json",
    body: JSON.stringify({
      file_id: file.id, tier: "agentic", version: "latest",
      ...(doc.kind === "pptx" ? { input_options: { presentation: { include_hidden_slides: true } } } : {}),
    }),
  }, "LlamaParse");
  const job = asString(result.id);
  if (!job) throw new Error("LlamaParse 没有返回解析任务的标识。");
  const saved = { ...doc, job };
  await pending.put(saved);
  return saved;
}

export async function getCloudPages(document: PendingDocument, key: string, signal: AbortSignal): Promise<DocumentPage[]> {
  const deadline = Date.now() + 45000;
  do {
    signal.throwIfAborted();
    const result = await requestJson({
      url: `${origin}/api/v2/parse/${encodeURIComponent(document.job)}?expand=markdown`,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    }, "LlamaParse");
    const status = asString(asRecord(result.job).status).toUpperCase();
    if (status === "COMPLETED") {
      const markdown = asRecord(result.markdown).pages;
      if (!Array.isArray(markdown)) throw new Error("云端解析已结束，但没有返回可引用的页面。");
      return markdown.map(asRecord).flatMap((page) => {
        const number = page.page_number;
        if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) return [];
        return [{ number, text: page.success === false ? "" : asString(page.markdown).trim() }];
      }).sort((a, b) => a.number - b.number);
    }
    if (status !== "PENDING" && status !== "RUNNING") {
      throw new Error(`云端解析状态为 ${status || "未知"}，可移除该任务后重试。`);
    }
    await delay(2500);
  } while (Date.now() < deadline);
  throw new Error("云端解析仍在运行，稍后可恢复任务。");
}
