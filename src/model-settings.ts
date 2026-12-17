import type { App } from "obsidian";
import { asRecord, asString, strings } from "./common.ts";
import { ChatModel, chatUrl } from "./model.ts";
import type { ModelConfig } from "./model.ts";

const storageKey = "kuling-settings";
export interface Provider {
  id: string;
  name: string;
  mode: ModelConfig["mode"];
  endpoint: string;
  keyId: string;
  models: string[];
}

interface Settings {
  providers: Provider[];
  active: string;
  parseKey: string;
}

export function modelIds(text: string): string[] {
  return [...new Set(text.split(/[\n,，]/).map((id) => id.trim()).filter(Boolean))];
}

export function modelChoices(settings: Settings) {
  return settings.providers.flatMap((provider) => provider.models.map((model) => ({
    provider, model, value: JSON.stringify([provider.id, model]), label: provider.name + " · " + model,
  })));
}

export function getSettings(app: App): Settings {
  const raw = asRecord(app.loadLocalStorage(storageKey));
  const parseKey = asString(raw.parseKey);
  if (Array.isArray(raw.providers)) {
    const providers = raw.providers.map((entry): Provider => {
      const p = asRecord(entry);
      return {
        id: asString(p.id), name: asString(p.name), mode: p.mode === "local" ? "local" : "cloud",
        endpoint: asString(p.endpoint), keyId: asString(p.keyId), models: modelIds(strings(p.models).join("\n")),
      };
    }).filter((p) => p.id);
    return { providers, active: asString(raw.active), parseKey };
  }

  // Convert v0.2 settings in memory. Do not silently switch a local user to a cloud service.
  const providers: Provider[] = [];
  let active = "";
  for (const mode of ["cloud", "local"] as const) {
    const local = mode === "local";
    const fallback = local ? "http://127.0.0.1:11434/v1" : "https://api.openai.com/v1";
    const storedEndpoint = raw[mode + "Endpoint"];
    const endpoint = typeof storedEndpoint === "string" ? storedEndpoint.trim() : fallback;
    const model = asString(raw[mode + "Model"]).trim();
    const keyId = asString(raw[mode + "Key"]);
    if (!model && !keyId && endpoint === fallback) continue;
    providers.push({ id: mode, name: local ? "本机模型" : "云端模型", mode, endpoint, keyId, models: model ? [model] : [] });
    if (model && mode === (raw.mode === "local" ? "local" : "cloud")) active = JSON.stringify([mode, model]);
  }
  return { providers, active, parseKey };
}

export function saveProvider(app: App, provider: Provider): void {
  const settings = getSettings(app);
  const item = {
    ...provider, name: provider.name.trim(), endpoint: provider.endpoint.trim(),
    models: modelIds(provider.models.join("\n")),
  };
  if (!item.name) throw new Error("请填写厂商名称。");
  if (settings.providers.some((p) => p.id !== item.id && p.name === item.name)) {
    throw new Error("厂商名称已使用，请换一个便于区分的名称。");
  }
  chatUrl(item.endpoint, item.mode);
  if (!item.models.length) throw new Error("请填写至少一个模型 ID。");
  const previous = modelChoices(settings).find((choice) => choice.value === settings.active);
  const index = settings.providers.findIndex((p) => p.id === item.id);
  if (index < 0) settings.providers.push(item);
  else settings.providers[index] = item;
  if (!previous || (previous.provider.id === item.id && !item.models.includes(previous.model))) {
    settings.active = JSON.stringify([item.id, item.models[0]]);
  }
  app.saveLocalStorage(storageKey, settings);
}

export function removeProvider(app: App, id: string): void {
  const settings = getSettings(app);
  settings.providers = settings.providers.filter((p) => p.id !== id);
  if (!modelChoices(settings).some((choice) => choice.value === settings.active)) settings.active = "";
  app.saveLocalStorage(storageKey, settings);
}

export function chooseModel(app: App, value: string): void {
  const settings = getSettings(app);
  if (!modelChoices(settings).some((choice) => choice.value === value)) throw new Error("模型配置已更改，请重新选择。");
  app.saveLocalStorage(storageKey, { ...settings, active: value });
}

export function setParseKey(app: App, id: string | null): void {
  app.saveLocalStorage(storageKey, { ...getSettings(app), parseKey: id ?? "" });
}

function secret(app: App, id: string, service: string): string {
  if (!id) return "";
  const key = app.secretStorage.getSecret(id);
  if (!key) throw new Error("请在当前设备的 KuLing 设置中重新选择「" + service + "」的密钥。");
  return key;
}

export function activeChoice(app: App) {
  const settings = getSettings(app);
  return modelChoices(settings).find((choice) => choice.value === settings.active);
}

export function selectedModel(app: App): ChatModel {
  const choice = activeChoice(app);
  if (!choice) throw new Error("请先在 KuLing 设置中添加厂商并选择模型。");
  const { provider, model, label } = choice;
  return new ChatModel({
    mode: provider.mode, endpoint: provider.endpoint, model, key: secret(app, provider.keyId, provider.name),
  }, label);
}

export function parseKey(app: App): string {
  const key = secret(app, getSettings(app).parseKey, "LlamaParse");
  if (!key) throw new Error("请先在 KuLing 设置中选择 LlamaParse 密钥。");
  return key;
}
