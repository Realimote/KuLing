import type { App } from "obsidian";

const minHeight = 44;

export function createGrip(parent: HTMLElement): HTMLElement {
  return parent.createDiv({ cls: "kuling-grip", attr: {
    role: "separator", tabindex: "0", "aria-orientation": "horizontal", "aria-label": "调整输入框高度",
  } });
}

export class ComposerResize {
  private observer: ResizeObserver;
  private preferred = 84;
  private height = 0;
  private limit = 0;

  private readonly heightKey: string;

  constructor(private app: App, private root: HTMLElement, private grip: HTMLElement, private input: HTMLTextAreaElement,
    private popup = false) {
    this.heightKey = popup ? "kuling-ask-height" : "kuling-composer-height";
    const saved = app.loadLocalStorage(this.heightKey);
    if (typeof saved === "number" && Number.isFinite(saved)) this.preferred = saved;
    grip.setAttribute("aria-valuemin", String(minHeight));
    this.layout();
    this.observer = new ResizeObserver(() => this.layout());
    this.observer.observe(root);

    let drag: { id: number; y: number; height: number } | undefined;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, y: event.clientY, height: this.height };
    });
    grip.addEventListener("pointermove", (event) => {
      if (drag?.id === event.pointerId) this.resize(drag.height + drag.y - event.clientY);
    });
    grip.addEventListener("lostpointercapture", (event) => {
      if (drag?.id !== event.pointerId) return;
      drag = undefined;
      this.save();
    });
    grip.addEventListener("keydown", (event) => {
      const heights: Record<string, number> = {
        ArrowUp: this.height + 16, ArrowDown: this.height - 16, Home: minHeight, End: this.limit,
      };
      if (!Object.hasOwn(heights, event.key)) return;
      event.preventDefault();
      this.resize(heights[event.key]);
      this.save();
    });
  }

  private layout(): void {
    const available = this.root.clientHeight;
    this.limit = Math.max(minHeight, Math.floor(this.popup ? available * 0.45 : Math.min(available * 0.6, available - 210)));
    this.grip.setAttribute("aria-valuemax", String(this.limit));
    this.apply(this.preferred);
  }

  private resize(height: number): void {
    this.apply(height);
    this.preferred = this.height;
  }

  private apply(height: number): void {
    this.height = Math.round(Math.max(minHeight, Math.min(this.limit, height)));
    this.input.style.height = this.height + "px";
    this.grip.setAttribute("aria-valuenow", String(this.height));
    this.grip.setAttribute("aria-valuetext", this.height + " 像素");
  }

  private save(): void {
    try {
      this.app.saveLocalStorage(this.heightKey, this.preferred);
    } catch {
      // Keep the current size even when local storage is full.
    }
  }

  disconnect(): void { this.observer.disconnect(); }
}
