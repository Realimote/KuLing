import { Modal, Notice, SecretComponent, Setting, setIcon } from "obsidian";
import type { App } from "obsidian";
import { errorText } from "./common.ts";
import { availableModels, saveProvider, removeProvider, getSettings, modelChoices } from "./model-settings.ts";
import type { Provider } from "./model-settings.ts";
import { profile, effortLabels, validEffort, checkProfile } from "./model-profile.ts";
import type { Profile } from "./model-profile.ts";

function action(parent: HTMLElement, text: string, fn: () => void, cls = "") {
  const button = parent.createEl("button", { text, cls, attr: { type: "button" } });
  button.addEventListener("click", fn);
  return button;
}

function trash(parent: HTMLElement, label: string, fn: () => void) {
  const button = action(parent, "", fn, "clickable-icon kuling-trash");
  button.setAttribute("aria-label", label);
  setIcon(button, "trash-2");
}

function field(parent: HTMLElement, label: string, value: string, change: (value: string) => void, placeholder = "") {
  const wrap = parent.createEl("label", { cls: "kuling-field" });
  wrap.createEl("span", { text: label });
  const input = wrap.createEl("input", { attr: { type: "text", placeholder, spellcheck: "false" } });
  input.value = value;
  input.addEventListener("input", () => change(input.value));
  return input;
}

function menu(parent: HTMLElement, label: string, options: Record<string, string>, value: string, change: (value: string) => void) {
  const wrap = parent.createEl("label", { cls: "kuling-field" });
  wrap.createEl("span", { text: label });
  const select = wrap.createEl("select", { cls: "dropdown" });
  for (const [key, text] of Object.entries(options)) select.createEl("option", { text, attr: { value: key } });
  select.value = value;
  select.addEventListener("change", () => change(select.value));
  return select;
}

function checkbox(parent: HTMLElement, text: string, checked: boolean) {
  const label = parent.createEl("label", { cls: "kuling-check" });
  const input = label.createEl("input", { attr: { type: "checkbox" } });
  input.checked = checked;
  label.createEl("span", { text });
  return input;
}

function editor(root: HTMLElement, item: Profile, open: boolean, remove: () => void) {
  const card = root.createDiv({ cls: "kuling-model-card" });
  const header = card.createDiv({ cls: "kuling-line" });
  const toggle = action(header, "", () => render(Boolean(body.hidden)), "kuling-expand");
  trash(header, "删除模型", remove);
  const body = card.createDiv({ cls: "kuling-editor" });
  const names = body.createDiv({ cls: "kuling-pair" });
  field(names, "显示名称", item.name, text => item.name = text, "默认使用模型 ID");
  const id = field(names, "模型 ID", item.id, text => item.id = text, "必填");
  const sizes = body.createDiv({ cls: "kuling-pair" });
  field(sizes, "上下文窗口", item.context, text => item.context = text, "例如 1M");
  field(sizes, "最大输出 token 数", item.output, text => item.output = text, "例如 131K");
  body.createEl("span", { text: "输入类型" });
  const inputs = body.createDiv({ cls: "kuling-line" });
  checkbox(inputs, "文本", true).disabled = true;
  const images = checkbox(inputs, "图片", item.images);
  images.addEventListener("change", () => item.images = images.checked);
  const reasoning = checkbox(body, "推理等级", item.reasoning);
  reasoning.parentElement?.classList.add("kuling-switch");
  const mapping = body.createDiv({ cls: "kuling-levels" });
  const rows = mapping.createDiv();
  const tiers = Object.keys(effortLabels);
  const add = action(mapping, "＋ 添加档位", () => {
    const tier = ["xhigh", "high", "medium", "low", "minimal", "none"].find(t => !item.levels.some(l => l.tier === t));
    if (validEffort(tier)) item.levels.push({ tier, value: tier });
    draw();
  });
  function draw() {
    mapping.hidden = !item.reasoning;
    rows.replaceChildren();
    for (const level of item.levels) {
      const row = rows.createDiv({ cls: "kuling-level" });
      const choices = tiers.filter(t => t === level.tier || !item.levels.some(l => l.tier === t));
      menu(row, "档位", Object.fromEntries(choices.map(t => [t, t])), level.tier, value => {
        if (!validEffort(value)) return;
        if (level.value === level.tier) level.value = value;
        level.tier = value;
        draw();
      });
      field(row, "API 参数值", level.value, value => level.value = value);
      trash(row, "删除档位", () => { item.levels.splice(item.levels.indexOf(level), 1); draw(); });
    }
    add.disabled = item.levels.length >= tiers.length;
  }
  reasoning.addEventListener("change", () => { item.reasoning = reasoning.checked; draw(); });
  draw();
  function render(expanded: boolean) {
    body.hidden = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.replaceChildren();
    toggle.createEl("span", { text: expanded ? "模型设置" : item.name || item.id || "新模型" });
    if (!expanded) toggle.createEl("small", { text: item.id });
    toggle.createEl("span", { text: expanded ? "⌄" : "›" });
  }
  render(open);
  return () => { render(true); id.focus(); };
}

export function deleteButton(parent: HTMLElement, app: App, provider: Provider, done: () => void) {
  let armed = false;
  const button = action(parent, "删除", () => {
    if (!armed) {
      armed = true;
      button.textContent = "确认删除";
      return;
    }
    removeProvider(app, provider.id);
    done();
  }, "kuling-delete");
  button.addEventListener("blur", () => { armed = false; button.textContent = "删除"; });
}

export class ProviderModal extends Modal {
  constructor(app: App, private initial: Provider | undefined, private changed: () => void) { super(app); }

  onClose(): void { this.contentEl.replaceChildren(); }

  onOpen(): void {
    const current = this.initial;
    const draft: Provider = current ? { ...current } : {
      id: crypto.randomUUID(), name: "", mode: "cloud", endpoint: "", keyId: "", models: [],
    };
    const original = () => draft.models.map(id => profile(id, draft.profiles?.find(p => p.id === id)));
    let items = original();
    const root = this.contentEl;
    this.modalEl.classList.add("kuling-provider-modal");
    root.replaceChildren();
    root.classList.add("kuling", "kuling-provider");
    this.setTitle(current?.name ?? "添加模型提供商");
    const done = () => { this.close(); this.changed(); };
    const top = root.createDiv({ cls: "kuling-line" });
    top.createEl("span", { text: "自定义", cls: "kuling-badge" });
    if (current) deleteButton(top, this.app, current, done);
    let picker: SecretComponent;
    let keyEndpoint = draft.endpoint;
    new Setting(root).setName("API 密钥").setDesc("使用 Obsidian Keychain。无需鉴权时可留空。")
      .addComponent(el => {
        picker = new SecretComponent(this.app, el).setValue(draft.keyId).onChange(value => {
          draft.keyId = value ?? "";
          keyEndpoint = draft.endpoint.trim();
        });
        return picker;
      });
    const bar = root.createDiv({ cls: "kuling-line kuling-section" });
    const toggle = action(bar, "模型 ⌄", () => {
      section.hidden = !section.hidden;
      toggle.textContent = section.hidden ? "模型 ›" : "模型 ⌄";
    }, "kuling-link");
    action(bar, "恢复默认", () => {
      items = items.map(item => profile(item.id, { name: item.name }));
      rerender();
      section.hidden = false;
      toggle.textContent = "模型 ⌄";
      results.replaceChildren();
    }, "kuling-link kuling-reset").setAttribute("aria-label", "保留模型 ID 和名称，重置参数与推理档位");
    const fetch = action(bar, "获取可用模型", async () => {
      fetch.disabled = true;
      status.textContent = "正在获取模型…";
      results.replaceChildren();
      try {
        verifyKey();
        const source = [draft.endpoint, draft.keyId, draft.mode].join("\n");
        const ids = await availableModels(this.app, draft);
        if (source !== [draft.endpoint, draft.keyId, draft.mode].join("\n")) throw new Error("连接信息已更改，请重新获取。");
        const select = menu(results, "可用模型", Object.fromEntries(ids.map(id => [id, id])), ids[0], () => {});
        action(results, "添加所选模型", () => {
          if (items.some(item => item.id.trim() === select.value)) return void new Notice("已添加此模型。");
          append(profile(select.value));
        });
        status.textContent = "";
      } catch (error) { status.textContent = errorText(error); }
      finally { fetch.disabled = false; }
    });
    const results = root.createDiv({ cls: "kuling-line" });
    const section = root.createDiv();
    const list = section.createDiv({ cls: "kuling-model-list" });
    const editors = new Map<Profile, () => void>();
    function mount(item: Profile, open: boolean) {
      const expand = editor(list, item, open, () => {
        items.splice(items.indexOf(item), 1);
        rerender();
      });
      editors.set(item, expand);
      if (open) expand();
    }
    function rerender() {
      list.replaceChildren();
      editors.clear();
      items.forEach(item => mount(item, false));
    }
    function append(item: Profile) {
      section.hidden = false;
      toggle.textContent = "模型 ⌄";
      items.push(item);
      mount(item, true);
    }
    rerender();
    action(section, "＋ 添加模型", () => append(profile("")));
    const advanced = root.createEl("details", { cls: "kuling-section" });
    advanced.open = !current;
    advanced.createEl("summary", { text: "高级设置" });
    field(advanced, "显示名称", draft.name, value => draft.name = value, "提供商名称");
    const address = field(advanced, "API 地址", draft.endpoint, value => draft.endpoint = value, "https://api.example.com/v1");
    function verifyKey() {
      if (draft.keyId && draft.endpoint.trim() !== keyEndpoint) {
        draft.keyId = "";
        picker.setValue("");
        throw new Error("API 地址已更改，请重新选择密钥。");
      }
    }
    address.addEventListener("change", () => {
      if (!keyEndpoint && !current?.keyId) keyEndpoint = draft.endpoint.trim();
      try { verifyKey(); } catch (error) { new Notice(errorText(error)); }
      results.replaceChildren();
    });
    const pair = advanced.createDiv({ cls: "kuling-pair" });
    menu(pair, "连接方式", { cloud: "云端 · HTTPS", local: "本机 · 回环地址" }, draft.mode,
      value => draft.mode = value === "local" ? "local" : "cloud");
    menu(pair, "API 协议", { chat: "OpenAI Chat Completions", responses: "OpenAI Responses" }, draft.protocol ?? "chat",
      value => draft.protocol = value === "responses" ? "responses" : "chat");
    menu(advanced, "重试策略", { default: "默认（仅临时错误）", off: "不重试" }, draft.retry === false ? "off" : "default",
      value => draft.retry = value !== "off");
    const footer = root.createDiv({ cls: "kuling-provider-footer" });
    const status = footer.createDiv({ cls: "kuling-status kuling-problem", attr: { role: "alert" } });
    const actions = footer.createDiv({ cls: "kuling-actions" });
    action(actions, "取消", () => this.close());
    action(actions, "保存", () => {
      try {
        verifyKey();
        if (!draft.name.trim() || !draft.endpoint.trim()) {
          advanced.open = true;
          throw new Error("请填写高级设置中的显示名称和 API 地址。");
        }
        if (!items.length) {
          append(profile(""));
          throw new Error("请添加至少一个模型。");
        }
        const ids = new Set<string>();
        for (const item of items) {
          const id = item.id.trim();
          try {
            if (!id || /[,，]/.test(id) || ids.has(id)) throw new Error("每行请填写一个不重复的模型 ID。");
            checkProfile(profile(id, item));
          } catch (error) {
            section.hidden = false;
            editors.get(item)?.();
            throw error;
          }
          ids.add(id);
        }
        const settings = getSettings(this.app);
        const active = modelChoices(settings).find(c => c.value === settings.active);
        saveProvider(this.app, { ...draft, models: [...ids], profiles: items.map(item => profile(item.id.trim(), item)) });
        if (active?.provider.id === draft.id && !ids.has(active.model)) new Notice("已切换到该提供商的第一个模型。");
        done();
      } catch (error) { status.textContent = errorText(error); }
    }, "mod-cta");
  }
}
