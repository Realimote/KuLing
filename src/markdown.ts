export interface Section {
  heading?: string;
  start: number;
  bodyStart: number;
  end: number;
}

export function frontmatterEnd(text: string): number {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) return 0;
  const match = text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m);
  return match?.index === 0 ? match[0].length : 0;
}

export function sectionsOf(text: string): Section[] {
  const start = frontmatterEnd(text);
  const result: Section[] = [{ start, bodyStart: start, end: text.length }];
  let fence: string | undefined;
  let previous: { offset: number; value: string } | undefined;
  let offset = start;
  for (const raw of text.slice(start).split("\n")) {
    const next = Math.min(text.length, offset + raw.length + 1);
    const line = raw.replace(/\r$/, "");
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      previous = undefined;
    } else if (marker) {
      fence = marker[1];
      previous = undefined;
    } else {
      const atx = line.match(/^ {0,3}#{1,6}(?:[ \t]+(.*)|[ \t]*$)/);
      const setext = previous && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line);
      const heading = atx ? (atx[1] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim()
        : setext ? previous?.value.trim() : undefined;
      if (heading) {
        const headingStart = setext && previous && !atx ? previous.offset : offset;
        result[result.length - 1].end = headingStart;
        result.push({ heading, start: headingStart, bodyStart: next, end: text.length });
        previous = undefined;
      } else {
        previous = line.trim() && !/^(?:\s{4}|\t| {0,3}(?:[-+*>]\s|\d+[.)]\s))/.test(line)
          ? { offset, value: line } : undefined;
      }
    }
    offset = next;
  }
  return result;
}

export function sectionAt(sections: Section[], offset: number): Section {
  for (let index = sections.length - 1; index > 0; index--) {
    if (sections[index].start <= offset) return sections[index];
  }
  return sections[0];
}

export function noteTarget(path: string, heading?: string): string {
  return heading ? `${path}#${heading}` : path;
}

export interface TextPatch {
  from: number;
  to: number;
  before: string;
  after: string;
}

export function editRange(text: string, from: number, to: number, mode: "insert" | "rewrite"): { from: number; to: number } {
  const contentStart = frontmatterEnd(text);
  if (mode === "insert") {
    const lineEnd = text.indexOf("\n", Math.max(contentStart, to));
    const boundary = lineEnd === -1 ? text.length : lineEnd;
    return { from: boundary, to: boundary };
  }
  if (from < to) {
    if (from < contentStart) throw new Error("请在属性区下方选择需要改写的正文。");
    return { from, to };
  }
  if (from < contentStart) throw new Error("请把光标移到笔记正文。");
  const section = sectionAt(sectionsOf(text), from);
  const body = text.slice(section.bodyStart, section.end);
  const start = section.bodyStart + (body.match(/^(?:[ \t]*\r?\n)*/)?.[0].length ?? 0);
  const end = section.bodyStart + body.trimEnd().length;
  if (start >= end) throw new Error("这个小节没有可改写的正文，可以改用插入。");
  return { from: start, to: end };
}

export function makePatch(text: string, from: number, to: number, replacement: string): TextPatch {
  if (from !== to) {
    const before = text.slice(from, to);
    const leading = before.match(/^(?:[ \t]*\r?\n)+/)?.[0] ?? "";
    const trailing = before.slice(leading.length).match(/(?:[ \t]*\r?\n)+[ \t]*$/)?.[0] ?? "";
    return { from, to, before, after: leading + replacement + trailing };
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  // Insert between lines even when the cursor is inside the line or its line ends in CRLF.
  const position = text[from - 1] === "\r" && text[from] === "\n" ? from - 1 : from;
  const preceding = text.slice(0, position);
  const prefix = !preceding || preceding.endsWith(eol + eol) ? "" : preceding.endsWith(eol) ? eol : eol + eol;
  const suffix = text.slice(position);
  const trailing = suffix.startsWith(eol) && !suffix.startsWith(eol + eol) ? eol : "";
  return { from: position, to: position, before: "", after: prefix + replacement + trailing };
}
