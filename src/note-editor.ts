import { MarkdownView } from "obsidian";
import type { App, Editor, TFile } from "obsidian";
import type { NoteContext } from "./library.ts";
import type { TextPatch } from "./markdown.ts";

export interface NoteSnapshot extends NoteContext {
  file: TFile;
  editor?: Editor;
}

export function editorSnapshot(file: TFile, editor: Editor): NoteSnapshot {
  return {
    path: file.path, file, editor, text: editor.getValue(),
    from: editor.posToOffset(editor.getCursor("from")), to: editor.posToOffset(editor.getCursor("to")),
  };
}

export function findEditor(app: App, file: TFile): Editor | undefined {
  const workspace = app.workspace;
  const views = [workspace.getActiveViewOfType(MarkdownView), workspace.getMostRecentLeaf()?.view,
    ...workspace.getLeavesOfType("markdown").map((leaf) => leaf.view)];
  const view = views.find((candidate): candidate is MarkdownView =>
    candidate instanceof MarkdownView && candidate.file === file && candidate.getMode() === "source");
  return view?.editor;
}

export async function captureNote(app: App, file: TFile): Promise<NoteSnapshot> {
  const editor = findEditor(app, file);
  if (editor) return editorSnapshot(file, editor);
  const text = await app.vault.read(file);
  return { path: file.path, file, text, from: text.length, to: text.length };
}

export async function applyNotePatch(app: App, snapshot: NoteSnapshot, patch: TextPatch): Promise<void> {
  const { vault, workspace } = app;
  const conflict = () => new Error("预览后的笔记或编辑器已变化。请重新生成预览。");
  const normalized = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const currentFile = () => vault.getFileByPath(snapshot.path) === snapshot.file;
  const liveViews = () => workspace.getLeavesOfType("markdown").map((leaf) => leaf.view)
    .filter((view): view is MarkdownView => view instanceof MarkdownView && view.file === snapshot.file && view.getMode() === "source");
  if (!currentFile()) throw conflict();
  if (snapshot.editor) {
    const { editor } = snapshot;
    const saved = await vault.read(snapshot.file);
    const views = liveViews();
    if (!currentFile() || normalized(saved) !== normalized(snapshot.text) || editor.getValue() !== snapshot.text
      || !views.some((view) => view.editor === editor) || views.some((view) => view.editor.getValue() !== snapshot.text)) {
      throw conflict();
    }
    editor.replaceRange(normalized(patch.after), editor.offsetToPos(patch.from), editor.offsetToPos(patch.to));
    return;
  }
  await vault.process(snapshot.file, (text) => {
    if (!currentFile() || text !== snapshot.text || liveViews().length) throw conflict();
    return text.slice(0, patch.from) + patch.after + text.slice(patch.to);
  });
}
