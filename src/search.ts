import { sectionsOf } from "./markdown.ts";
import type { Section } from "./markdown.ts";

const chinese = /\p{Script=Han}/u;
const stopWords = new Set(["a", "an", "the", "of", "is", "to", "in", "what", "why", "how", "and", "for", "this", "请", "我", "什么", "这个", "解释", "一下", "是", "的", "和", "为什么", "如何", "能", "吗", "帮", "请问"]);
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : undefined;

export function normalizeSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

export function queryTerms(query: string): string[] {
  const normalized = normalizeSearch(query);
  const words = segmenter
    ? Array.from(segmenter.segment(normalized), (part) => part.isWordLike ? part.segment : "")
    : normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = words.filter((word) => word && !stopWords.has(word));
  // Bigram matching also covers Chinese compounds absent from the segmenter's dictionary.
  for (const run of normalized.match(/\p{Script=Han}{2,}/gu) ?? []) {
    const characters = Array.from(run);
    for (let index = 0; index + 1 < characters.length; index++) {
      const pair = characters.slice(index, index + 2).join("");
      if (!stopWords.has(pair)) terms.push(pair);
    }
  }
  return Array.from(new Set(terms)).slice(0, 40);
}

export interface IndexedNote {
  path: string;
  title: string;
  content: string;
  sections: Section[];
  display: string;
  properties: string;
  searchable: string;
}

export function indexNote(path: string, content: string, properties = ""): IndexedNote {
  const title = path.split("/").pop()?.replace(/\.md$/i, "") ?? path;
  const sections = sectionsOf(content);
  if (sections[0].start) sections.unshift({ start: 0, bodyStart: 0, end: sections[0].start });
  return {
    path,
    title,
    content,
    sections,
    display: normalizeSearch(`${title} ${path}`),
    properties: normalizeSearch(properties),
    searchable: normalizeSearch(content),
  };
}

export interface Passage {
  path: string;
  heading?: string;
  offset: number;
  nextOffset?: number;
  text: string;
}

function uniqueHeading(note: IndexedNote, section: Section): string | undefined {
  const heading = section.heading;
  if (!heading || /[#\[\]|\\]/.test(heading)) return undefined;
  return note.sections.filter((other) => other.heading?.toLowerCase() === heading.toLowerCase()).length === 1 ? heading : undefined;
}

export function readPassage(note: IndexedNote, section: Section, offset: number, limit: number): Passage {
  const start = Math.max(section.start, Math.min(offset, section.end));
  const end = Math.min(section.end, start + limit);
  return {
    path: note.path,
    heading: uniqueHeading(note, section),
    offset: start,
    nextOffset: end < note.content.length ? end : undefined,
    text: note.content.slice(start, end).trim(),
  };
}

function matchScore(text: string, terms: string[]): number {
  return terms.reduce((score, term) => score + (text.includes(term) ? (term.length === 1 && chinese.test(term) ? 0.4 : 1) : 0), 0);
}

export function rankNotes(
  notes: Iterable<IndexedNote>,
  query: string,
  related: ReadonlySet<string>,
  limit: number,
  folder = "",
): Passage[] {
  const searchableQuery = normalizeSearch(query.trim());
  const terms = queryTerms(query);
  const ranked: { note: IndexedNote; score: number }[] = [];
  for (const note of notes) {
    if (folder && !note.path.startsWith(folder + "/")) continue;
    const titleMatch = matchScore(note.display, terms);
    const propertyMatch = matchScore(note.properties, terms);
    const bodyMatch = matchScore(note.searchable, terms);
    const phrase = searchableQuery && note.searchable.includes(searchableQuery) ? 6 : 0;
    const score = titleMatch * 4 + propertyMatch * 3 + bodyMatch * 2 + phrase;
    if (score || related.has(note.path)) ranked.push({ note, score: score + (related.has(note.path) ? 2 : 0) });
  }
  ranked.sort((a, b) => b.score - a.score || a.note.path.localeCompare(b.note.path));
  return ranked.slice(0, limit).map(({ note }) => {
    let best = note.sections.find((section) => section.end > section.start) ?? note.sections[0];
    let bestScore = -1;
    for (const section of note.sections) {
      if (section.end <= section.start) continue;
      const value = normalizeSearch(note.content.slice(section.start, section.end));
      const score = matchScore(value, terms) + 3 * matchScore(normalizeSearch(section.heading ?? ""), terms);
      if (score > bestScore) {
        best = section;
        bestScore = score;
      }
    }
    const body = normalizeSearch(note.content.slice(best.start, best.end));
    const hits = terms.map((term) => body.indexOf(term)).filter((position) => position >= 0);
    const start = hits.length ? best.start + Math.max(0, Math.min(...hits) - 240) : best.start;
    return readPassage(note, best, start, 1800);
  }).filter((passage) => passage.text);
}
