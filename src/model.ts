import { requestUrl } from "obsidian";
import { asRecord, asString, delay } from "./common.ts";

export interface ModelConfig {
  mode: "local" | "cloud";
  endpoint: string;
  model: string;
  key: string;
  globalPrompt?: string;
  effort?: string;
  protocol?: "chat" | "responses";
  retry?: boolean;
  context?: number;
  output?: number;
  images?: boolean;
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
  const root = url.toString().replace(/\/+$/, "").replace(/\/responses$/, "");
  return root.endsWith("/chat/completions") ? root : `${root}/chat/completions`;
}

export async function requestJson(
  input: Parameters<typeof requestUrl>[0],
  service: string,
  retry = false,
): Promise<Record<string, unknown>> {
  let response: Awaited<ReturnType<typeof requestUrl>>;
  try {
    response = await requestUrl({ ...input, throw: false });
  } catch {
    throw new Error(`无法连接${service}，请检查当前设备的网络和服务地址。`);
  }
  if (retry && [429, 502, 503, 504].includes(response.status)) {
    await delay(1000);
    return requestJson(input, service);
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
  private image?: string;
  private outputs = new WeakMap<Message, unknown[]>();

  attachImage(data: string): void {
    if (!this.config.images) throw new Error("当前模型未启用图片输入。");
    this.image = data;
  }

  get sourceBudget(): number {
    return this.config.context ? Math.max(0, Math.floor((this.config.context - (this.config.output ?? 0)) * 0.6)) : 36000;
  }

  private input(messages: Message[], responses: boolean): unknown[] {
    const last = messages.map(message => message.role).lastIndexOf("user");
    const items: unknown[] = [];
    messages.forEach((message, index) => {
      if (this.image && index === last) {
        items.push({ role: "user", content: responses
          ? [{ type: "input_text", text: message.content }, { type: "input_image", image_url: this.image }]
          : [{ type: "text", text: message.content }, { type: "image_url", image_url: { url: this.image } }] });
      } else if (responses && message.role === "tool") {
        items.push({ type: "function_call_output", call_id: message.tool_call_id, output: message.content });
      } else if (responses && this.outputs.has(message)) {
        items.push(...this.outputs.get(message)!);
      } else items.push(message);
    });
    return items;
  }

  constructor(private config: ModelConfig, readonly label = config.model) {
    if (!config.model.trim()) throw new Error("请先在 KuLing 设置中填写模型名。");
    this.url = chatUrl(config.endpoint, config.mode);
    if (config.protocol === "responses") this.url = this.url.replace(/\/chat\/completions$/, "/responses");
  }

  async complete(messages: Message[], tools?: ToolDefinition[]): Promise<Extract<Message, { role: "assistant" }>> {
    const prompt = this.config.globalPrompt?.trim();
    if (prompt) {
      const first = messages[0];
      messages = first?.role === "system"
        ? [{ role: "system", content: prompt + "\n\n" + first.content }, ...messages.slice(1)]
        : [{ role: "system", content: prompt }, ...messages];
    }
    const { model, output, effort, context } = this.config;
    const responses = this.config.protocol === "responses";
    const input = this.input(messages, responses);
    const body = responses ? {
      model, input, store: false, include: ["reasoning.encrypted_content"], max_output_tokens: output,
      reasoning: effort ? { effort } : undefined,
      tools: tools?.map(tool => ({ type: "function", ...tool.function, strict: false })),
    } : {
      model, messages: input, stream: false, reasoning_effort: effort,
      max_completion_tokens: output, tools: tools?.length ? tools : undefined,
    };
    if (context) {
      const estimate = Math.ceil(JSON.stringify(body, (_, value) => typeof value === "string" && value.startsWith("data:image/") ? "" : value)
        .replace(/[^\x00-\x7F]/g, "xxx").length / 3) + (this.image ? 1024 : 0);
      if (estimate + (output ?? 0) > context) throw new Error("预计超出上下文窗口，请缩小选区、减少历史或降低输出上限。");
    }
    const result = await requestJson({
      url: this.url,
      method: "POST",
      contentType: "application/json",
      headers: this.config.key ? { Authorization: `Bearer ${this.config.key}` } : {},
      body: JSON.stringify(body),
    }, "模型", this.config.retry !== false);
    if (responses) {
      if (result.status === "incomplete") throw new Error("模型输出未完成，请检查输出上限。");
      const items = Array.isArray(result.output) ? result.output.map(asRecord) : [];
      const text = items.flatMap(item => Array.isArray(item.content) ? item.content : [])
        .map(part => asString(asRecord(part).text)).join("").trim();
      const calls = items.filter(item => item.type === "function_call").map((item): ToolCall => ({
        type: "function", id: asString(item.call_id), function: { name: asString(item.name), arguments: asString(item.arguments) },
      }));
      if (!text && !calls.length) throw new Error("模型没有返回可用内容。");
      const reply = { role: "assistant" as const, content: text || null, tool_calls: calls.length ? calls : undefined };
      if (calls.length) this.outputs.set(reply, items);
      return reply;
    }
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
