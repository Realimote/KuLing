import { requestUrl } from "obsidian";
import { asRecord, asString } from "./common.ts";

export interface ModelConfig {
  mode: "local" | "cloud";
  endpoint: string;
  model: string;
  key: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: { type: "object"; properties: Record<string, object>; required?: string[]; additionalProperties: false };
  };
}

export function chatUrl(base: string, mode: ModelConfig["mode"]): string {
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    throw new Error("模型 API 地址无效，请在 KuLing 设置中检查。");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("模型 API 地址应只包含主机与路径。");
  if (mode === "local") {
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!loopback || !["http:", "https:"].includes(url.protocol)) {
      throw new Error("本机模式需要 localhost、127.0.0.1 或 [::1] 模型地址。");
    }
  } else if (url.protocol !== "https:") {
    throw new Error("云端模型 API 地址需要使用 HTTPS。");
  }
  const root = url.toString().replace(/\/+$/, "");
  return root.endsWith("/chat/completions") ? root : `${root}/chat/completions`;
}

export async function requestJson(
  input: Parameters<typeof requestUrl>[0],
  service: string,
): Promise<Record<string, unknown>> {
  let response: Awaited<ReturnType<typeof requestUrl>>;
  try {
    response = await requestUrl({ ...input, throw: false });
  } catch {
    throw new Error(`无法连接${service}，请检查当前设备的网络和服务地址。`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${service}返回 HTTP ${response.status}，请检查服务地址、密钥和调用额度。`);
  }
  try {
    const data = asRecord(response.json);
    if ("error" in data && data.error) throw new Error();
    return data;
  } catch {
    throw new Error(`${service}未返回可用的 JSON 响应。`);
  }
}

export class ChatModel {
  private url: string;

  constructor(private config: ModelConfig, readonly label = config.model) {
    if (!config.model.trim()) throw new Error("请先在 KuLing 设置中填写模型名。");
    this.url = chatUrl(config.endpoint, config.mode);
  }

  async complete(messages: Message[], tools?: ToolDefinition[]): Promise<Extract<Message, { role: "assistant" }>> {
    const result = await requestJson({
      url: this.url,
      method: "POST",
      contentType: "application/json",
      headers: this.config.key ? { Authorization: `Bearer ${this.config.key}` } : {},
      body: JSON.stringify({
        model: this.config.model.trim(),
        messages,
        stream: false,
        ...(tools?.length ? { tools } : {}),
      }),
    }, "模型");
    const choice = asRecord(Array.isArray(result.choices) ? result.choices[0] : undefined);
    if (choice.finish_reason === "length") throw new Error("模型输出达到长度上限，请缩小问题或选区。");
    const received = asRecord(choice.message);
    const content = asString(received.content).replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
    const parsedCalls = Array.isArray(received.tool_calls) ? received.tool_calls : [];
    const toolCalls = parsedCalls.map((raw): ToolCall => {
      const call = asRecord(raw);
      const fn = asRecord(call.function);
      const id = asString(call.id);
      const name = asString(fn.name);
      if (!id || !name) throw new Error("模型返回的工具调用缺少标识。");
      return { id, type: "function", function: { name, arguments: asString(fn.arguments) } };
    });
    if (!content && !toolCalls.length) throw new Error("模型没有返回可用内容。");
    const reasoning = asString(received.reasoning_content);
    return {
      role: "assistant",
      content: content || null,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      ...(reasoning && toolCalls.length ? { reasoning_content: reasoning } : {}),
    };
  }
}
