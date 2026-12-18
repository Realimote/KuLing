import { asRecord, asString } from "./common.ts";

export const effortLabels = { none: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高" };
export type Effort = keyof typeof effortLabels;
export type Level = { tier: Effort; value: string };
export interface Profile {
  id: string;
  name: string;
  context: string;
  output: string;
  images: boolean;
  reasoning: boolean;
  levels: Level[];
}

export function validEffort(value: unknown): value is Effort {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(effortLabels, value);
}

export function profile(id: string, data?: unknown): Profile {
  const raw = asRecord(data);
  const levels: Level[] = [];
  for (const entry of Array.isArray(raw.levels) ? raw.levels : ["low", "medium", "high"].map(tier => ({ tier, value: tier }))) {
    const { tier, value } = asRecord(entry);
    if (validEffort(tier)) levels.push({ tier, value: asString(value).trim() });
  }
  return { id, name: asString(raw.name).trim(), context: asString(raw.context).trim(), output: asString(raw.output).trim(),
    images: raw.images === true, reasoning: raw.reasoning !== false, levels };
}

export function tokens(text: string): number | undefined {
  if (!text) return;
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text);
  const n = match && Number(match[1]) * ({ k: 1000, m: 1000000 }[match[2].toLowerCase()] ?? 1);
  if (!n || !Number.isSafeInteger(n)) throw new Error("Token 数请填写正整数或 128K、1M 等格式。");
  return n;
}

export function checkProfile(item: Profile): void {
  const context = tokens(item.context);
  const output = tokens(item.output);
  if (context && output && output >= context) throw new Error("最大输出必须小于上下文窗口。");
  if (item.reasoning && (!item.levels.length || item.levels.some(level => !level.value)
      || new Set(item.levels.map(level => level.tier)).size !== item.levels.length)) {
    throw new Error("请填写 API 参数值，且推理档位不能为空或重复。");
  }
}
