import { unzipSync } from "fflate";
import { loadPdfJs } from "obsidian";
import { delay } from "./common.ts";

export type DocumentKind = "pdf" | "pptx";
export interface DocumentPage { number: number; text: string; }
export const maxDocumentBytes = 32 * 1024 * 1024;

export function documentKind(name: string): DocumentKind | undefined {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension === "pdf" || extension === "pptx" ? extension : undefined;
}

interface PdfJs {
  getDocument(options: { data: Uint8Array; isEvalSupported: false; disableFontFace: true }): {
    promise: Promise<{
      numPages: number;
      getPage(page: number): Promise<{ getTextContent(): Promise<{ items: { str?: string; hasEOL?: boolean }[] }> }>;
    }>;
    destroy(): Promise<void>;
  };
}

async function pdfPages(data: ArrayBuffer, signal?: AbortSignal): Promise<DocumentPage[]> {
  const pdfjs = await loadPdfJs() as PdfJs;
  if (typeof pdfjs?.getDocument !== "function") throw new Error("Obsidian 的 PDF 解析器未加载，请更新应用。");
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), isEvalSupported: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const pages: DocumentPage[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const text = items.map((item) => typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
      pages.push({ number, text: text.trim() });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

function readXml(archive: Record<string, Uint8Array>, path: string): XMLDocument {
  const data = archive[path];
  if (!data) throw new Error(`PPTX 缺少 ${path}。`);
  const utf16 = data[0] === 0xff && data[1] === 0xfe ? "utf-16le" : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(utf16).decode(data);
  if (/<!DOCTYPE/i.test(text)) throw new Error("PPTX 的 XML 包含不支持的文档类型。");
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.getElementsByTagName("parsererror").length) throw new Error(`PPTX 的 ${path} 无法解析。`);
  return document;
}

function elements(root: XMLDocument | Element, name: string): Element[] {
  return Array.from(root.getElementsByTagNameNS("*", name));
}

function relationshipTarget(target: string): string {
  const parts: string[] = target.startsWith("/") ? [] : ["ppt"];
  for (const segment of decodeURIComponent(target).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) throw new Error("PPTX 包含无效的幻灯片路径。");
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  const path = parts.join("/");
  if (!path.startsWith("ppt/") || !path.endsWith(".xml")) throw new Error("PPTX 包含无效的幻灯片路径。");
  return path;
}

async function pptxPages(data: ArrayBuffer, signal?: AbortSignal): Promise<DocumentPage[]> {
  let inflated = 0;
  const archive = unzipSync(new Uint8Array(data), { filter: ({ name, originalSize }) => {
    const xml = name.startsWith("ppt/") && /\.(xml|rels)$/.test(name);
    if (xml) inflated += originalSize;
    if (inflated > 40 * 1024 * 1024) throw new Error("PPTX 解压后的 XML 过大，请拆分课件。");
    return xml;
  } });
  const presentation = readXml(archive, "ppt/presentation.xml");
  const relationships = readXml(archive, "ppt/_rels/presentation.xml.rels");
  const targets = new Map<string, string>();
  for (const link of elements(relationships, "Relationship")) {
    if (!link.getAttribute("Type")?.endsWith("/slide") || link.getAttribute("TargetMode") === "External") continue;
    const id = link.getAttribute("Id");
    const target = link.getAttribute("Target");
    if (id && target) targets.set(id, relationshipTarget(target));
  }
  const pages: DocumentPage[] = [];
  for (const [index, entry] of elements(presentation, "sldId").entries()) {
    signal?.throwIfAborted();
    const relation = Array.from(entry.attributes).find((attribute) =>
      attribute.localName === "id" && attribute.namespaceURI?.endsWith("/relationships"));
    const target = relation && targets.get(relation.value);
    if (!target) throw new Error(`PPTX 无法定位第 ${index + 1} 张幻灯片。`);
    const slide = readXml(archive, target);
    const paragraphs = elements(slide, "p").filter((paragraph) => paragraph.namespaceURI?.includes("drawingml"));
    const text = paragraphs.map((paragraph) => elements(paragraph, "t").map((run) => run.textContent ?? "").join("")).join("\n").trim();
    pages.push({ number: index + 1, text });
    if (index % 12 === 11) await delay(0);
  }
  return pages;
}

export async function parseDocument(kind: DocumentKind, data: ArrayBuffer, signal?: AbortSignal): Promise<DocumentPage[]> {
  if (!data.byteLength || data.byteLength > maxDocumentBytes) throw new Error("请选择小于 32 MiB 的非空课件。");
  signal?.throwIfAborted();
  return kind === "pdf" ? pdfPages(data, signal) : pptxPages(data, signal);
}
