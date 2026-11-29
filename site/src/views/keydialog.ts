import { el } from "../format";
import { loadApiKey, saveApiKey } from "../prefs";

/**
 * Lets a visitor use their own free OpenAlex key instead of the shared anonymous allowance.
 * The key stays in this browser (localStorage) and is only ever sent to api.openalex.org.
 */
export class KeyDialog {
  private dialog: HTMLDialogElement;
  private input: HTMLInputElement;
  private status: HTMLElement;
  private remove: HTMLButtonElement;

  constructor(private onChange: () => void) {
    this.dialog = el("dialog", { class: "picker key-dialog", "aria-labelledby": "key-title" });
    this.input = el("input", {
      type: "password",
      id: "openalex-key",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: "Paste your OpenAlex API key",
    });
    this.status = el("p", { class: "faint small", "aria-live": "polite" });
    const save = el("button", { class: "btn primary", type: "button" }, "Save key");
    save.addEventListener("click", () => {
      const v = this.input.value.trim();
      if (!/^[\w-]{6,200}$/.test(v)) {
        this.status.textContent = "That doesn't look like an OpenAlex key (letters, numbers, - and _ only).";
        return;
      }
      saveApiKey(v);
      this.close();
    });
    this.remove = el("button", { class: "btn", type: "button" }, "Remove key");
    this.remove.addEventListener("click", () => {
      saveApiKey(null);
      this.close();
    });
    const cancel = el("button", { class: "btn", type: "button" }, "Cancel");
    cancel.addEventListener("click", () => this.dialog.close());
    const x = el("button", { class: "btn square picker-close", type: "button", "aria-label": "Close" }, "×");
    x.addEventListener("click", () => this.dialog.close());

    this.dialog.append(
      el(
        "div",
        { class: "picker-head" },
        el("h2", { id: "key-title" }, "Use your own OpenAlex key"),
        el(
          "p",
          { class: "muted" },
          "Without a key, everyone on your network shares a small free daily allowance from OpenAlex. A free personal key gives you far more searches. Get one at ",
          el("a", { href: "https://openalex.org/settings/api", target: "_blank", rel: "noopener" }, "openalex.org/settings/api"),
          ".",
        ),
        x,
      ),
      el(
        "div",
        { class: "key-body" },
        el("label", { for: "openalex-key" }, "API key"),
        this.input,
        this.status,
        el(
          "p",
          { class: "faint small" },
          "Your key is saved only in this browser and is sent only to api.openalex.org. It is never put in links you share.",
        ),
      ),
      el("div", { class: "picker-foot" }, this.remove, el("span", { class: "spacer" }), cancel, save),
    );
    document.body.append(this.dialog);
  }

  open(): void {
    const has = !!loadApiKey();
    this.input.value = "";
    this.status.textContent = has ? "A key is saved in this browser. Paste a new one to replace it." : "";
    this.remove.hidden = !has;
    this.dialog.showModal();
    this.input.focus();
  }

  private close(): void {
    this.dialog.close();
    this.onChange();
  }
}
