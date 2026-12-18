import type { App, TFile } from "obsidian";
import { delay } from "./common.ts";
import { sectionAt } from "./markdown.ts";
import { indexNote, rankNotes, readPassage } from "./search.ts";
import type { IndexedNote, Passage } from "./search.ts";

export interface NoteContext {
  path: string;
  text: string;
  from: number;
  to: number;
}

interface CacheEntry {
  modified: number;
  size: number;
  note: IndexedNote;
}

export class VaultLibrary {
  private cache = new Map<string, CacheEntry>();
  private indexing?: Promise<void>;

  constructor(private app: App) {}

  invalidate(path: string): void {
    this.cache.delete(path);
  }

  private properties(file: TFile): string {
    const properties = this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!properties) return "";
    return Object.entries(properties)
      .filter(([name]) => name !== "position")
      .map(([name, value]) => `${name} ${typeof value === "string" ? value : JSON.stringify(value) ?? ""}`)
      .join("\n");
  }

  private async update(paths?: ReadonlySet<string>): Promise<void> {
    const present = new Set<string>();
    const files = paths
      ? Array.from(paths, (path) => this.app.vault.getFileByPath(path))
      : this.app.vault.getMarkdownFiles();
    for (const [index, file] of files.entries()) {
      if (!file || file.extension.toLowerCase() !== "md") continue;
      const path = file.path;
      present.add(path);
      const { mtime: modified, size } = file.stat;
      const cached = this.cache.get(path);
      if (cached?.modified === modified && cached.size === size) continue;
      this.cache.delete(path);
      const content = await this.app.vault.cachedRead(file).catch(() => undefined);
      if (content !== undefined && file.path === path && file.stat.mtime === modified && file.stat.size === size) {
        this.cache.set(path, { modified, size, note: indexNote(path, content, this.properties(file)) });
      }
      if (index % 24 === 23) await delay(0);
    }
    for (const path of paths ?? this.cache.keys()) {
      if (!present.has(path)) this.cache.delete(path);
    }
  }

  async search(
    query: string, active?: NoteContext, folder = "",
    links = active ? new Set(this.related(active.path)) : undefined,
  ): Promise<Passage[]> {
    if (links) {
      await this.update(links);
    } else {
      this.indexing ??= this.update().finally(() => { this.indexing = undefined; });
      await this.indexing;
    }
    const notes: IndexedNote[] = [];
    for (const path of links ?? this.cache.keys()) {
      const entry = this.cache.get(path);
      if (entry && path !== active?.path) notes.push(entry.note);
    }
    if (active) notes.push(indexNote(active.path, active.text));
    return rankNotes(notes, query, links ?? new Set<string>(), 7, folder);
  }

  async read(path: string, options: { heading?: string; offset?: number; active?: NoteContext } = {}): Promise<Passage | null> {
    const file = this.app.vault.getFileByPath(path);
    if (file?.extension.toLowerCase() !== "md") return null;
    const active = options.active?.path === path ? options.active : undefined;
    const content = active?.text ?? await this.app.vault.read(file);
    const note = indexNote(path, content);
    const offset = options.offset ?? active?.from ?? 0;
    const section = options.heading
      ? note.sections.find((item) => item.heading === options.heading)
      : sectionAt(note.sections, offset);
    if (!section) return null;
    const start = options.offset ?? (active && !options.heading ? Math.max(section.start, offset - 800) : section.start);
    return readPassage(note, section, start, 3000);
  }

  related(path: string): string[] {
    const links = this.app.metadataCache.resolvedLinks;
    const targets = new Set(Object.keys(links[path] ?? {}));
    for (const [source, outgoing] of Object.entries(links)) {
      if (Object.prototype.hasOwnProperty.call(outgoing, path)) targets.add(source);
    }
    const file = this.app.vault.getFileByPath(path);
    const cache = file && this.app.metadataCache.getFileCache(file);
    for (const { link } of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
      const target = this.app.metadataCache.getFirstLinkpathDest(link.split("#", 1)[0], path);
      if (target) targets.add(target.path);
    }
    return Array.from(targets).filter((target) => target !== path && /\.md$/i.test(target));
  }

  folders(prefix = ""): string[] {
    return this.app.vault.getAllFolders().map((folder) => folder.path)
      .filter((path) => !prefix || path === prefix || path.startsWith(prefix + "/"))
      .sort((left, right) => left.localeCompare(right, "zh"));
  }
}
