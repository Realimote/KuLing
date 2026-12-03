import { Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type { App, Plugin } from "obsidian";
import { asRecord, asString, errorText } from "./common.ts";
import { ChatModel } from "./model.ts";

const storageKey = "kuling-settings";
const defaultSettings = {
  mode: "cloud",
  cloudEndpoint: "https://api.openai.com/v1",
  cloudModel: "",
  cloudKey: "",
  localEndpoint: "http://127.0.0.1:11434/v1",
  localModel: "",
  localKey: "",
  parseKey: "",
};

type Settings = typeof defaultSettings;

export function getSettings(app: App): Settings {
  const stored = asRecord(app.loadLocalStorage(storageKey));
  const settings = { ...defaultSettings };
  for (const name of Object.keys(defaultSettings) as (keyof Settings)[]) {
    if (typeof stored[name] === "string") settings[name] = asString(stored[name]);
  }
  return settings;
}

function saveSetting(app: App, name: keyof Settings, value: string): void {
  app.saveLocalStorage(storageKey, { ...getSettings(app), [name]: value.trim() });
}

function secret(app: App, id: string, service: string): string {
  if (!id) return "";
  const key = app.secretStorage.getSecret(id);
  if (!key) throw new Error(`请在当前设备的 KuLing 设置中重新选择${service}密钥。`);
  return key;
}

export function selectedModel(app: App): ChatModel {
  const settings = getSettings(app);
  if (settings.mode === "local") {
    return new ChatModel({
      mode: "local",
      endpoint: settings.localEndpoint,
      model: settings.localModel,
      key: secret(app, settings.localKey, "本机模型"),
    });
  }
  return new ChatModel({
    mode: "cloud",
    endpoint: settings.cloudEndpoint,
    model: settings.cloudModel,
    key: secret(app, settings.cloudKey, "云端模型"),
  });
}

export function parseKey(app: App): string {
  const key = secret(app, getSettings(app).parseKey, "LlamaParse");
  if (!key) throw new Error("请先在 KuLing 设置中选择 LlamaParse 密钥。");
  return key;
}

export class KuLingSettingsTab extends PluginSettingTab {
  constructor(app: App, plugin: Plugin, private openRules: () => Promise<void>) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, app } = this;
    containerEl.replaceChildren();
    const settings = getSettings(app);

    new Setting(containerEl).setName("模型运行方式")
      .setDesc("本机模式连接这台设备的回环地址。云端模式会发送本次任务用到的片段。")
      .addDropdown((dropdown) => dropdown.addOption("cloud", "直连云端").addOption("local", "本机模型")
        .setValue(settings.mode).onChange((value) => saveSetting(app, "mode", value)));

    const input = (name: keyof Settings, label: string, description: string) => {
      new Setting(containerEl).setName(label).setDesc(description)
        .addText((text) => text.setValue(settings[name]).onChange((value) => saveSetting(app, name, value)));
    };
    const key = (name: keyof Settings, label: string, description: string) => {
      new Setting(containerEl).setName(label).setDesc(description)
        .addComponent((element) => new SecretComponent(app, element).setValue(settings[name])
          .onChange((value) => saveSetting(app, name, value)));
    };

    input("cloudEndpoint", "云端模型 API", "提供兼容 Chat Completions 的 HTTPS 地址。");
    input("cloudModel", "云端模型名称", "填写供应商提供的模型标识，问答需要工具调用能力。");
    key("cloudKey", "云端模型密钥", "从当前设备的 Obsidian Keychain 选择。");
    input("localEndpoint", "本机模型 API", "例如 Ollama 的 http://127.0.0.1:11434/v1 或 llama-server 的 http://127.0.0.1:8080/v1。");
    input("localModel", "本机模型名称", "填写本机服务已加载的模型标识。");
    key("localKey", "本机模型密钥", "本机服务需要鉴权时选择。");
    key("parseKey", "LlamaParse 密钥", "在导入时选择云端版面解析才会上传课件。");

    new Setting(containerEl).setName("课件归档规则").setDesc("用库内笔记设置课程别名、目录、原件位置和模板。")
      .addButton((button) => button.setButtonText("打开规则笔记").onClick(async () => {
        try {
          await this.openRules();
        } catch (error) {
          new Notice(errorText(error));
        }
      }));
  }
}
