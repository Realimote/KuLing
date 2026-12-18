import { Notice } from "obsidian";
import type { App } from "obsidian";
import { errorText } from "./common.ts";
import { chooseModel, getSettings, modelChoices, setModelEffort } from "./model-settings.ts";

import { effortLabels } from "./model-profile.ts";

export class ModelControls {
  private modelSelect: HTMLSelectElement;
  private effort: HTMLSelectElement;
  private modelOptions = "";
  private levels = "";
  private image?: HTMLInputElement;

  bindImage(image: HTMLInputElement): void {
    this.image = image;
    this.refresh();
  }

  constructor(private app: App, controls: HTMLElement, changed: () => void, private showProvider = false) {
    this.modelSelect = controls.createEl("select", { cls: "kuling-model dropdown", attr: { "aria-label": "切换模型" } });
    this.modelSelect.addEventListener("change", () => {
      try {
        if (this.image) this.image.value = "";
        chooseModel(this.app, this.modelSelect.value);
      } catch (error) {
        new Notice(errorText(error));
      }
      this.refresh();
      changed();
    });
    this.effort = controls.createEl("select", { cls: "kuling-effort dropdown", attr: { "aria-label": "思考强度" } });
    this.effort.addEventListener("change", () => {
      try {
        setModelEffort(app, this.modelSelect.value, this.effort.value);
      } catch (error) {
        new Notice(errorText(error));
      }
      this.refresh();
      changed();
    });
    this.refresh();
  }

  refresh(): void {
    const settings = getSettings(this.app);
    const choices = modelChoices(settings);
    const active = choices.find((choice) => choice.value === settings.active);
    if (this.image) {
      if (this.modelSelect.value !== active?.value || !active?.item.images) this.image.value = "";
      this.image.hidden = !active?.item.images;
    }
    const signature = JSON.stringify([Boolean(active), choices.map(({ value, label }) => [value, label])]);
    if (signature !== this.modelOptions) {
      this.modelOptions = signature;
      this.modelSelect.replaceChildren();
      if (!active) {
        const option = this.modelSelect.createEl("option", { text: choices.length ? "选择模型" : "未配置模型", attr: { value: "" } });
        option.disabled = true;
      }
      const counts = new Map<string, number>();
      for (const { name: model } of choices) counts.set(model, (counts.get(model) ?? 0) + 1);
      const groups = new Map<string, HTMLOptGroupElement>();
      for (const { provider, name: model, value } of choices) {
        let group = groups.get(provider.id);
        if (!group) {
          group = this.modelSelect.createEl("optgroup", { attr: { label: provider.name } });
          groups.set(provider.id, group);
        }
        const text = !this.showProvider && counts.get(model) === 1 ? model : model + " · " + provider.name;
        group.createEl("option", { text, attr: { value } });
      }
    }
    const tiers = active?.item.reasoning ? active.item.levels.map(level => level.tier) : [];
    if (this.levels !== JSON.stringify(tiers)) {
      this.levels = JSON.stringify(tiers);
      this.effort.replaceChildren();
      this.effort.createEl("option", { text: "思考：默认", attr: { value: "" } });
      for (const tier of tiers) this.effort.createEl("option", { text: "思考：" + effortLabels[tier], attr: { value: tier } });
    }
    this.effort.value = settings.efforts[active?.value ?? ""] ?? "";
    this.effort.disabled = !tiers.length;
    this.effort.hidden = !!active && !tiers.length;
    this.modelSelect.value = active?.value ?? "";
    this.modelSelect.disabled = !choices.length;
    this.modelSelect.setAttribute("aria-label", active ? "切换模型 · " + active.label : "在 KuLing 设置中添加模型提供商并选择模型");
  }
}
