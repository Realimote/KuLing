import { profile, checkProfile, tokens, effortLabels, validEffort } from "./model-profile.ts";
import type { Profile, Effort } from "./model-profile.ts";
import type { App } from "obsidian";
import { asRecord, asString, strings } from "./common.ts";
import { ChatModel, chatUrl, requestJson } from "./model.ts";
import type { ModelConfig } from "./model.ts";

const storageKey = "kuling-settings";
export interface Provider {
  id: string;
  name: string;
  mode: ModelConfig["mode"];
  endpoint: string;
  keyId: string;
  models: string[];
  profiles?: Profile[];
  protocol?: "chat" | "responses";
  retry?: boolean;
}

interface Preferences {
  globalPrompt: string;
  efforts: Partial<Record<string, Effort>>;
}

interface Settings extends Preferences {
  providers: Provider[];
  active: string;
  parseKey: string;
}

export function modelIds(text: string): string[] {
  return [...new Set(text.split(/[\n,，]/).map((id) => id.trim()).filter(Boolean))];
}

export function modelChoices(settings: Settings) {
  return settings.providers.flatMap((provider) => provider.models.map(model => {
    const item = provider.profiles?.find(p => p.id === model) ?? profile(model);
    const name = item.name || model;
    return { provider, model, name, item, value: JSON.stringify([provider.id, model]), label: provider.name + " · " + name };
  }));
}

export function getSettings(app: App): Settings {
  const raw = asRecord(app.loadLocalStorage(storageKey));
  const preferences: Preferences = {
    globalPrompt: asString(raw.globalPrompt),
    efforts: {},
  };
  const parseKey = asString(raw.parseKey);
  if (Array.isArray(raw.providers)) {
    const providers = raw.providers.map((entry): Provider => {
      const p = asRecord(entry);
      return {
        protocol: p.protocol === "responses" ? "responses" : "chat", retry: p.retry !== false,
        profiles: Array.isArray(p.profiles) ? p.profiles.map(row => profile(asString(asRecord(row).id), row)) : [],
        id: asString(p.id), name: asString(p.name), mode: p.mode === "local" ? "local" : "cloud",
        endpoint: asString(p.endpoint), keyId: asString(p.keyId), models: modelIds(strings(p.models).join("\n")),
      };
    }).filter((p) => p.id);
    const settings = { providers, active: asString(raw.active), parseKey, ...preferences };
    const stored = asRecord(raw.efforts);
    for (const { value } of modelChoices(settings)) {
      // Preserve the previous shared setting only for models present at migration.
      const effort = raw.efforts === undefined ? raw.effort : stored[value];
      if (validEffort(effort)) settings.efforts[value] = effort;
    }
    return settings;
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
  return { providers, active, parseKey, ...preferences };
}

function saveModels(app: App, settings: Settings): void {
  const keys = new Set(modelChoices(settings).filter(({ item, value }) =>
    item.reasoning && item.levels.some(level => level.tier === settings.efforts[value])).map(item => item.value));
  for (const key of Object.keys(settings.efforts)) {
    if (!keys.has(key)) delete settings.efforts[key];
  }
  app.saveLocalStorage(storageKey, settings);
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
  item.profiles = item.models.map(id => profile(id, provider.profiles?.find(p => p.id === id)));
  item.profiles.forEach(checkProfile);
  const previous = modelChoices(settings).find((choice) => choice.value === settings.active);
  const index = settings.providers.findIndex((p) => p.id === item.id);
  if (index < 0) settings.providers.push(item);
  else settings.providers[index] = item;
  if (!previous || (previous.provider.id === item.id && !item.models.includes(previous.model))) {
    settings.active = JSON.stringify([item.id, item.models[0]]);
  }
  saveModels(app, settings);
}

export function removeProvider(app: App, id: string): void {
  const settings = getSettings(app);
  settings.providers = settings.providers.filter((p) => p.id !== id);
  if (!modelChoices(settings).some((choice) => choice.value === settings.active)) settings.active = "";
  saveModels(app, settings);
}

export function chooseModel(app: App, value: string): void {
  const settings = getSettings(app);
  if (!modelChoices(settings).some((choice) => choice.value === value)) throw new Error("模型配置已更改，请重新选择。");
  app.saveLocalStorage(storageKey, { ...settings, active: value });
}

export function setGlobalPrompt(app: App, globalPrompt: string): void {
  app.saveLocalStorage(storageKey, { ...getSettings(app), globalPrompt });
}

export function setModelEffort(app: App, key: string, effort: string): void {
  const settings = getSettings(app);
  const choice = modelChoices(settings).find(item => item.value === key);
  if (!choice) throw new Error("模型配置已更改，请重新选择。");
  if (validEffort(effort) && choice.item.reasoning && choice.item.levels.some(level => level.tier === effort)) settings.efforts[key] = effort;
  else if (!effort) delete settings.efforts[key];
  else throw new Error("无效的思考强度。");
  app.saveLocalStorage(storageKey, settings);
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

export function activeChoice(app: App, settings = getSettings(app)) {
  return modelChoices(settings).find((choice) => choice.value === settings.active);
}

export function selectedModel(app: App): ChatModel {
  const settings = getSettings(app);
  const choice = activeChoice(app, settings);
  if (!choice) throw new Error("请先在 KuLing 设置中添加模型提供商并选择模型。");
  const { provider, model, label } = choice;
  const effort = settings.efforts[choice.value];
  return new ChatModel({
    globalPrompt: settings.globalPrompt, effort: choice.item.levels.find(level => level.tier === effort)?.value,
    protocol: provider.protocol, retry: provider.retry, context: tokens(choice.item.context), output: tokens(choice.item.output),
    images: choice.item.images,
    mode: provider.mode, endpoint: provider.endpoint, model, key: secret(app, provider.keyId, provider.name),
  }, effort ? label + " · 思考：" + effortLabels[effort] : label);
}

export function parseKey(app: App): string {
  const key = secret(app, getSettings(app).parseKey, "LlamaParse");
  if (!key) throw new Error("请先在 KuLing 设置中选择 LlamaParse 密钥。");
  return key;
}

export async function availableModels(app: App, provider: Provider): Promise<string[]> {
  const key = secret(app, provider.keyId, provider.name);
  const url = chatUrl(provider.endpoint, provider.mode).replace(/\/chat\/completions$/, "/models");
  const result = await requestJson({ url, method: "GET", headers: key ? { Authorization: "Bearer " + key } : {} }, "模型列表");
  const ids = Array.isArray(result.data) ? result.data.map(entry => asString(asRecord(entry).id)).filter(Boolean) : [];
  if (!ids.length) throw new Error("未返回模型 ID，请手动添加。");
  return [...new Set(ids)];
}
