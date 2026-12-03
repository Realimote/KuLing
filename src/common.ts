export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function strings(value: unknown): string[] {
  return typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "KuLing 遇到未知错误。";
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds));
}

export function sha256(data: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("当前 WebView 不支持文件校验，请更新 Obsidian 和系统 WebView。");
  return globalThis.crypto.subtle.digest("SHA-256", data).then((hash) =>
    Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""));
}
