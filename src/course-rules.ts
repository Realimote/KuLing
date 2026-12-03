import { asRecord, asString, strings } from "./common.ts";
import { normalizeSearch } from "./search.ts";

export const rulesPath = "KuLing/归档规则.md";
export const rulesExample = `---
inbox: 收件箱
courses: []
---

# 课件归档规则

将课程、目录和模板填入笔记的 YAML 属性。路径均相对于当前 Vault。

\`\`\`yaml
inbox: 收件箱
courses:
  - id: CS101
    aliases: [计算机导论, Computer Science 101]
    folder: 课程/计算机导论
    index: 课程/计算机导论/课程索引.md
    attachments: 课程/计算机导论/课件
    template: 模板/课件笔记.md
\`\`\`

每门课程需要填写 id 和 folder。其他字段可省略。模板可使用 {{title}}、{{source}} 和 {{summary}}。
`;

export interface Course {
  id: string;
  aliases: string[];
  folder: string;
  index: string;
  attachments?: string;
  template: string;
}

export interface FolderMatch { folder: string; terms: string[]; }
export interface Rules { inbox: string; courses: Course[]; }
export type Route = { folder?: string; candidates: string[]; reason: string };

const reservedNames = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

export function portablePath(input: string): string {
  const path = input.trim().replace(/\/$/, "");
  if (!path && (input.trim() === "/" || !input.trim())) return "";
  const invalid = path.split("/").some((part) =>
    !part || /^[.]/.test(part) || /[. ]$/.test(part) || /[<>:"\\|?*\u0000-\u001f\u007f#^[\]]/.test(part) || reservedNames.test(part));
  if (invalid) throw new Error(`路径「${input}」含有 Obsidian 或 Windows 文件名不支持的字符。`);
  return path;
}

export function safeStem(title: string): string {
  let name = title.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f#^[\]]/g, "-").trim();
  name = Array.from(name).slice(0, 72).join("").replace(/^[. ]+|[. ]+$/g, "");
  if (reservedNames.test(name)) name = "_" + name;
  return name || "课件";
}

export function parseRules(frontmatter: unknown): Rules {
  const data = asRecord(frontmatter);
  if (data.courses !== undefined && !Array.isArray(data.courses)) throw new Error("归档规则中的 courses 需要是列表。");
  const courses = (Array.isArray(data.courses) ? data.courses : []).map((value, index): Course => {
    const course = asRecord(value);
    const id = asString(course.id).trim() || (typeof course.id === "number" ? String(course.id) : "");
    const folder = asString(course.folder).trim();
    if (!id || !folder) throw new Error(`归档规则的第 ${index + 1} 门课程需要 id 和 folder。`);
    const attachments = asString(course.attachments);
    return {
      id,
      aliases: strings(course.aliases).map((alias) => alias.trim()).filter(Boolean),
      folder: portablePath(folder),
      index: portablePath(asString(course.index)),
      template: portablePath(asString(course.template)),
      attachments: attachments ? portablePath(attachments) : undefined,
    };
  });
  return { inbox: portablePath(asString(data.inbox) || "收件箱"), courses };
}

function contains(term: string, evidence: string): boolean {
  const needle = normalizeSearch(term.trim());
  if (!needle) return false;
  if (/^[a-z0-9 ._-]+$/.test(needle)) {
    const boundary = `(?:^|[^a-z0-9])`;
    const pattern = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(boundary + pattern + boundary).test(evidence);
  }
  return evidence.includes(needle);
}

export function chooseRoute(
  name: string,
  text: string,
  override: string,
  courses: Course[],
  indexes: FolderMatch[],
  folders: string[],
): Route {
  if (override.trim()) return { folder: portablePath(override), candidates: [], reason: "本次指定的目录" };
  const evidence = normalizeSearch(`${name}\n${text}`);
  const matched = (choices: FolderMatch[]) => Array.from(new Set(choices.filter((choice) =>
    choice.terms.some((term) => contains(term, evidence))).map((choice) => choice.folder)));
  const byRule = matched(courses.map((course) => ({ folder: course.folder, terms: [course.id, ...course.aliases] })));
  if (byRule.length === 1) return { folder: byRule[0], candidates: byRule, reason: "匹配课程归档规则" };
  if (byRule.length > 1) return { candidates: byRule, reason: "课件匹配多个课程规则" };
  const byIndex = matched(indexes);
  if (byIndex.length === 1) return { folder: byIndex[0], candidates: byIndex, reason: "匹配现有课程索引" };
  if (byIndex.length > 1) return { candidates: byIndex, reason: "课件匹配多个课程索引" };
  const candidates = matched(folders.map((folder) => ({ folder, terms: [folder.split("/").pop() ?? ""] })));
  return { candidates, reason: candidates.length ? "按目录名称找到候选" : "请选择归档目录" };
}

export function joinVaultPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}
