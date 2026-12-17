import type { App, TFile } from "obsidian";
import { askVault } from "./agent.ts";
import type { PriorTurn, QuestionMode } from "./agent.ts";
import { errorText } from "./common.ts";
import type { VaultLibrary } from "./library.ts";
import { editRange, makePatch, noteTarget } from "./markdown.ts";
import type { TextPatch } from "./markdown.ts";
import type { ChatModel } from "./model.ts";
import { applyNotePatch, captureNote } from "./note-editor.ts";
import type { NoteSnapshot } from "./note-editor.ts";

export interface Turn extends PriorTurn {
  modelLabel?: string;
  mode: QuestionMode;
  steps: string[];
  sources: { id: string; path: string; heading?: string }[];
  error?: string;
  applied?: boolean;
}

interface Transcript {
  turns: Turn[];
  draft: string;
}

interface Preview {
  note: NoteSnapshot;
  patch: TextPatch;
  turn: Turn;
}

export class Conversation implements Transcript {
  turns: Turn[];
  draft: string;
  mode: QuestionMode = "ask";
  preview?: Preview;
  running?: AbortController;
  applying = false;
  error = "";

  constructor(readonly file: TFile | null, saved?: Transcript) {
    this.turns = saved?.turns ?? [];
    this.draft = saved?.draft ?? "";
  }

  stop(): void {
    if (!this.running) return;
    this.running.abort();
    this.running = undefined;
    this.turns[this.turns.length - 1].error = "已停止";
  }
}

const historyKey = "kuling-conversations-v1";

// Keep editor references, request controllers and full note snapshots out of saved history.
export class ConversationStore {
  readonly pages = new Map<TFile | null, Conversation>();
  private saved: Map<string, Transcript>;
  current?: Conversation;
  pinned = false;

  constructor(private app: App, private library: VaultLibrary, private changed: () => void) {
    const records = app.loadLocalStorage(historyKey);
    this.saved = new Map(Array.isArray(records) ? records : []);
  }

  select(file: TFile | null, pin = false): Conversation {
    let page = this.pages.get(file);
    if (!page) {
      const saved = file ? this.saved.get(file.path) : undefined;
      page = new Conversation(file, saved && structuredClone(saved));
      this.pages.set(file, page);
    }
    this.current = page;
    this.pinned = pin;
    this.changed();
    return page;
  }

  follow(file: TFile): void {
    if (!this.pinned && this.current?.file !== file) this.select(file);
  }

  close(page: Conversation): void {
    page.stop();
    page.preview = undefined;
    this.pages.delete(page.file);
    if (this.current === page) {
      this.pinned = false;
      this.current = undefined;
    }
  }

  restore(page: Conversation): void {
    this.pages.set(page.file, page);
  }

  private persist(next: Map<string, Transcript>): void {
    this.app.saveLocalStorage(historyKey, next.size ? [...next] : null);
    this.saved = next;
  }

  retain(page: Conversation, keep: boolean): void {
    if (!page.file) return;
    const next = new Map(this.saved);
    if (keep) next.set(page.file.path, structuredClone({ turns: page.turns, draft: page.draft }));
    else next.delete(page.file.path);
    this.persist(next);
  }

  rename(oldPath: string, newPath: string): void {
    const next = new Map(this.saved);
    for (const [path, record] of this.saved) {
      if (path !== oldPath && !path.startsWith(oldPath + "/")) continue;
      next.delete(path);
      next.set(newPath + path.slice(oldPath.length), record);
    }
    if (next.size !== this.saved.size || [...next.keys()].some((key) => !this.saved.has(key))) this.persist(next);
    this.changed();
  }

  async send(
    page: Conversation, question: string, model: () => Pick<ChatModel, "complete"> & { label?: string },
    snapshot?: NoteSnapshot, mode = page.mode,
  ): Promise<void> {
    if (!question.trim() || page.running || page.applying || this.pages.get(page.file) !== page) return;
    if (snapshot && snapshot.file !== page.file) return;
    const controller = new AbortController();
    const { signal } = controller;
    page.running = controller;
    page.error = "";
    const turn: Turn = { question, mode, answer: "", selection: "", steps: [], sources: [] };
    const history = page.turns.filter((entry) => entry.answer);
    page.turns.push(turn);
    this.changed();
    try {
      const client = model();
      turn.modelLabel = client.label;
      const note = snapshot ?? (page.file ? await captureNote(this.app, page.file) : undefined);
      signal.throwIfAborted();
      if (mode === "rewrite" && !note?.editor) throw new Error("请在编辑模式中选择需要改写的内容。");
      if (note) turn.selection = note.text.slice(note.from, note.to).slice(0, 6000);
      const range = note && mode !== "ask" ? editRange(note.text, note.from, note.to, mode) : undefined;
      const answer = await askVault(client, this.library, question, note, mode, range, signal, history, (event) => {
        if (signal.aborted) return;
        turn.steps.push(event);
        this.changed();
      });
      signal.throwIfAborted();
      if (!answer.text) throw new Error("模型没有返回可用正文。");
      turn.answer = answer.text;
      turn.sources = answer.sources.map(({ id, path, heading }) => ({ id, path, heading }));
      if (range && note) {
        const text = answer.text.replace(/\[(S\d+)\](?!\()/g, (marker: string, id: string) => {
          const source = answer.sources.find((item) => item.id === id);
          return source ? `[[${noteTarget(source.path, source.heading)}|${id}]]` : marker;
        });
        const eol = note.text.includes("\r\n") ? "\r\n" : "\n";
        const patch = makePatch(note.text, range.from, range.to, text.replace(/\r?\n/g, eol));
        page.preview = { note, patch, turn };
      }
    } catch (error) {
      if (!signal.aborted) turn.error = errorText(error);
    } finally {
      if (page.running === controller) {
        page.running = undefined;
        this.changed();
      }
    }
  }

  async apply(page: Conversation): Promise<void> {
    const preview = page.preview;
    if (!preview || page.applying || this.current !== page) return;
    page.applying = true;
    page.error = "";
    this.changed();
    try {
      await applyNotePatch(this.app, preview.note, preview.patch);
      preview.turn.applied = true;
      page.preview = undefined;
    } catch (error) {
      page.error = errorText(error);
    } finally {
      page.applying = false;
      this.changed();
    }
  }
}
