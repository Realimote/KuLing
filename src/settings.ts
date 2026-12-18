import { Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type { App, Plugin } from "obsidian";
import { errorText } from "./common.ts";
import { getSettings, setParseKey, setGlobalPrompt } from "./model-settings.ts";
import type { Provider } from "./model-settings.ts";
import { ProviderModal, deleteButton } from "./provider-modal.ts";
import { ModelControls } from "./model-controls.ts";

export class KuLingSettingsTab extends PluginSettingTab {
  constructor(app: App, plugin: Plugin, private openRules: () => Promise<void>, private refreshChats: () => void) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, app } = this;
    containerEl.replaceChildren();
    const settings = getSettings(app);
    const edit = (provider?: Provider) => new ProviderModal(app, provider, () => {
      this.display();
      this.refreshChats();
    }).open();

    containerEl.classList.add("kuling-settings");
    containerEl.createEl("h3", { text: "模型" });
    containerEl.createDiv({ cls: "kuling-context", text: "配置提供商的 API 密钥和模型。绿点表示已配置，未验证连接。" });
    const providers = containerEl.createDiv({ cls: "kuling-providers" });
    for (const provider of settings.providers) {
      const card = providers.createDiv({ cls: "kuling-provider-card kuling-line" });
      card.createEl("span", { text: provider.name });
      card.createEl("small", { cls: "kuling-badge", text: provider.mode === "local" ? "本机" : "自定义" });
      if (provider.models.length) card.createEl("span", { cls: "kuling-dot", attr: { "aria-label": "已配置" } });
      card.createEl("button", { text: "编辑" }).addEventListener("click", () => edit(provider));
      deleteButton(card, app, provider, () => { this.display(); this.refreshChats(); });
    }
    providers.createEl("button", { text: "＋ 添加模型提供商", cls: "kuling-add-provider" })
      .addEventListener("click", () => edit());
    if (settings.providers.length) {
      containerEl.createEl("h3", { text: "当前模型" });
      new ModelControls(app, containerEl.createDiv({ cls: "kuling-model-row" }), this.refreshChats, true);
    }
    containerEl.createDiv({ cls: "kuling-context", text: "云端模型会收到提示词、相关笔记片段和近期对话。" });
    const field = containerEl.createEl("label", { cls: "kuling-field" });
    field.createEl("strong", { text: "全局提示词" });
    const prompt = field.createEl("textarea", { attr: {
      rows: "4", placeholder: "例如：先给结论，再用一个例子解释。适用于所有模型的问答、编辑和课件整理。",
    } });
    prompt.value = settings.globalPrompt;
    prompt.addEventListener("input", () => setGlobalPrompt(app, prompt.value));

    containerEl.createEl("h3", { text: "课件导入" });
    new Setting(containerEl).setName("LlamaParse 密钥").setDesc("在导入时选择云端版面解析才会上传课件。")
      .addComponent((element) => new SecretComponent(app, element).setValue(settings.parseKey)
        .onChange((value) => setParseKey(app, value)));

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
