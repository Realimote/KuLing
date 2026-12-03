interface KuLingElementOptions {
  cls?: string;
  text?: string;
  value?: string;
  attr?: Record<string, string>;
}

interface HTMLElement {
  createEl<K extends keyof HTMLElementTagNameMap>(tag: K, options?: KuLingElementOptions): HTMLElementTagNameMap[K];
  createDiv(options?: KuLingElementOptions): HTMLDivElement;
}

// Only the public Obsidian APIs used by KuLing. The app supplies the module at runtime.
// https://github.com/obsidianmd/obsidian-api
declare module "obsidian" {
  export interface EventRef { }
  export class TAbstractFile { path: string; name: string; }
  export class TFile extends TAbstractFile {
    basename: string;
    extension: string;
    stat: { mtime: number; size: number };
  }
  export class TFolder extends TAbstractFile { }

  export interface Vault {
    getAbstractFileByPath(path: string): TAbstractFile | null;
    getFileByPath(path: string): TFile | null;
    getMarkdownFiles(): TFile[];
    getFiles(): TFile[];
    getAllFolders(includeRoot?: boolean): TFolder[];
    cachedRead(file: TFile): Promise<string>;
    read(file: TFile): Promise<string>;
    readBinary(file: TFile): Promise<ArrayBuffer>;
    create(path: string, text: string): Promise<TFile>;
    createBinary(path: string, data: ArrayBuffer): Promise<TFile>;
    createFolder(path: string): Promise<TFolder>;
    process(file: TFile, change: (data: string) => string): Promise<string>;
    on(name: "create" | "modify" | "delete", callback: (file: TAbstractFile) => void): EventRef;
    on(name: "rename", callback: (file: TAbstractFile, oldPath: string) => void): EventRef;
  }

  export interface CachedMetadata {
    frontmatter?: Record<string, unknown>;
    links?: { link: string }[];
    embeds?: { link: string }[];
  }
  export interface MetadataCache {
    resolvedLinks: Record<string, Record<string, number>>;
    getFileCache(file: TFile): CachedMetadata | null;
    getFirstLinkpathDest(link: string, sourcePath: string): TFile | null;
    on(name: "changed", callback: (file: TFile) => void): EventRef;
  }

  export interface EditorPosition { line: number; ch: number; }
  export interface Editor {
    getValue(): string;
    getCursor(which?: "from" | "to" | "head" | "anchor"): EditorPosition;
    posToOffset(position: EditorPosition): number;
    offsetToPos(offset: number): EditorPosition;
    replaceRange(text: string, from: EditorPosition, to?: EditorPosition): void;
  }

  export class MarkdownView {
    file: TFile | null;
    editor: Editor;
    getMode(): "source" | "preview";
  }
  export class WorkspaceLeaf {
    view: unknown;
  }
  export interface Workspace {
    getActiveViewOfType(type: typeof MarkdownView): MarkdownView | null;
    getActiveFile(): TFile | null;
    getLeavesOfType(type: string): WorkspaceLeaf[];
    openLinkText(linkText: string, sourcePath: string, newLeaf?: boolean): Promise<void>;
  }
  export interface App {
    vault: Vault;
    workspace: Workspace;
    metadataCache: MetadataCache;
    secretStorage: { getSecret(id: string): string | null };
    loadLocalStorage(key: string): unknown;
    saveLocalStorage(key: string, data: unknown): void;
  }

  export class Plugin {
    app: App;
    addCommand(command: {
      id: string;
      name: string;
      callback?: () => void;
      editorCallback?: (editor: Editor, view: MarkdownView | { file: TFile | null }) => void;
    }): void;
    addRibbonIcon(icon: string, title: string, callback: () => void): HTMLElement;
    addSettingTab(tab: PluginSettingTab): void;
    registerEvent(eventRef: EventRef): void;
  }
  export class Modal {
    constructor(app: App);
    app: App;
    contentEl: HTMLElement;
    setTitle(title: string): this;
    open(): void;
    close(): void;
    onOpen(): void;
    onClose(): void;
  }
  export abstract class PluginSettingTab {
    constructor(app: App, plugin: Plugin);
    app: App;
    containerEl: HTMLElement;
    abstract display(): void;
  }
  export class SecretComponent {
    constructor(app: App, containerEl: HTMLElement);
    setValue(id: string): this;
    onChange(callback: (id: string) => unknown): this;
  }
  export class Setting {
    constructor(containerEl: HTMLElement);
    setName(name: string): this;
    setDesc(description: string): this;
    addComponent<T>(create: (container: HTMLElement) => T): this;
    addText(callback: (text: { setValue(value: string): typeof text; onChange(fn: (value: string) => void): typeof text }) => void): this;
    addDropdown(callback: (dropdown: { setValue(value: string): typeof dropdown; addOption(value: string, label: string): typeof dropdown; onChange(fn: (value: string) => void): typeof dropdown }) => void): this;
    addButton(callback: (button: { setButtonText(value: string): typeof button; onClick(fn: () => unknown): typeof button }) => void): this;
  }
  export class Notice { constructor(message: string, timeout?: number); }
  export function getFrontMatterInfo(text: string): { exists: boolean; frontmatter: string; contentStart: number };
  export function parseYaml(text: string): unknown;
  export function stringifyYaml(data: unknown): string;
  export function loadPdfJs(): Promise<unknown>;
  export function requestUrl(input: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    contentType?: string;
    body?: string | ArrayBuffer;
    throw?: boolean;
  }): Promise<{ status: number; text: string; json: unknown }>;
}
