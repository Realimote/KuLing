import { Modal, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type { App, Plugin } from "obsidian";
import { errorText } from "./common.ts";
import { chooseModel, getSettings, modelChoices, modelIds, removeProvider, saveProvider, setParseKey } from "./model-settings.ts";
import type { Provider } from "./model-settings.ts";

class ProviderModal extends Modal {
  constructor(app: App, private initial: Provider | undefined, private changed: () => void) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    const current = this.initial;
    const draft: Provider = current ? { ...current } : {
      id: crypto.randomUUID(), name: "", mode: "cloud", endpoint: "", keyId: "", models: [],
    };
    this.setTitle(current ? "编辑模型厂商" : "添加模型厂商");
    root.classList.add("kuling", "kuling-provider");
    const field = (title: string) => {
      const label = root.createEl("label", { cls: "kuling-field" });
      label.createEl("strong", { text: title });
      return label;
    };
    const name = field("厂商名称").createEl("input", { attr: { type: "text", placeholder: "例如，实验室网关" } });
    name.value = draft.name;
    const mode = field("连接方式").createEl("select");
    mode.createEl("option", { text: "云端 · HTTPS", attr: { value: "cloud" } });
    mode.createEl("option", { text: "本机 · 回环地址", attr: { value: "local" } });
    mode.value = draft.mode;
    const address = field("API 地址").createEl("input", { attr: { type: "text", spellcheck: "false" } });
    address.value = draft.endpoint;
    const updateHint = () => {
      address.placeholder = mode.value === "local" ? "http://127.0.0.1:11434/v1" : "https://api.example.com/v1";
    };
    updateHint();
    mode.addEventListener("change", updateHint);
    let picker: SecretComponent;
    new Setting(root).setName("API 密钥").setDesc("从 Obsidian Keychain 选择。无需鉴权的服务可留空。")
      .addComponent((el) => {
        picker = new SecretComponent(this.app, el).setValue(draft.keyId).onChange((id) => { draft.keyId = id ?? ""; });
        return picker;
      });
    address.addEventListener("change", () => {
      if (address.value.trim() !== draft.endpoint && draft.keyId) {
        draft.keyId = "";
        picker.setValue("");
        new Notice("API 地址已更改，请为新地址重新选择密钥。");
      }
      draft.endpoint = address.value.trim();
    });
    const models = field("模型 ID").createEl("textarea", { attr: {
      rows: "4", spellcheck: "false", placeholder: "每行一个模型 ID，也可用逗号分隔",
    } });
    models.value = draft.models.join("\n");
    root.createEl("p", { cls: "kuling-context", text: "同一厂商的模型共用地址和密钥。请使用支持 Chat Completions 和工具调用的模型。" });
    const status = root.createDiv({ cls: "kuling-status kuling-problem", attr: { role: "alert" } });
    const actions = root.createDiv({ cls: "kuling-actions" });
    if (current) {
      const remove = actions.createEl("button", { text: "移除厂商", cls: "mod-warning" });
      let confirm = false;
      remove.addEventListener("click", () => {
        if (!confirm) {
          confirm = true;
          remove.textContent = "确认移除";
          status.textContent = "将移除此厂商下的全部模型。Keychain 中的密钥会保留。";
          return;
        }
        try {
          removeProvider(this.app, current.id);
          this.close();
          this.changed();
        } catch (error) {
          status.textContent = errorText(error);
        }
      });
    }
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    actions.createEl("button", { text: "保存", cls: "mod-cta" }).addEventListener("click", () => {
      try {
        saveProvider(this.app, {
          ...draft, name: name.value, mode: mode.value === "local" ? "local" : "cloud",
          endpoint: address.value, models: modelIds(models.value),
        });
        this.close();
        this.changed();
      } catch (error) {
        status.textContent = errorText(error);
      }
    });
    name.focus();
  }
}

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

    new Setting(containerEl).setName("模型厂商")
      .setDesc("配置多个云端或本机服务。选择云端模型后，后续提问会向该服务发送相关笔记片段和本页近期对话。")
      .addButton((button) => button.setButtonText("添加厂商").onClick(() => edit()));
    const choices = modelChoices(settings);
    if (choices.length) {
      new Setting(containerEl).setName("当前模型").setDesc("与右侧边栏同步，用于后续提问、编辑和课件导入。")
        .addDropdown((dropdown) => {
          if (!settings.active) dropdown.addOption("", "请选择模型");
          for (const item of choices) dropdown.addOption(item.value, item.label);
          dropdown.setValue(settings.active).onChange((value) => {
            if (!value) return;
            try {
              chooseModel(app, value);
              this.refreshChats();
            } catch (error) {
              new Notice(errorText(error));
            }
            this.display();
          });
        });
    }
    for (const provider of settings.providers) {
      const kind = provider.mode === "local" ? "本机" : "云端";
      new Setting(containerEl).setName(provider.name)
        .setDesc([kind, provider.endpoint, provider.models.join("、") || "尚未填写模型 ID"].join(" · "))
        .addButton((button) => button.setButtonText("编辑").onClick(() => edit(provider)));
    }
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
