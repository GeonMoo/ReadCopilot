import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { ProviderClient } from "../analysis/provider/provider-client";
import { createProviderConfig, supportsVision } from "../analysis/provider/provider-config";
import type PdfContextualAnnotationPlugin from "../main";
import { deleteProviderProfile, normalizeProvider, PROVIDER_NAMES, providerChoice, rememberProvider, selectProvider, type ProviderChoice, type ProviderSettings } from "./plugin-settings";

export class PdfContextualAnnotationSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: PdfContextualAnnotationPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Annotations root")
      .setDesc("Vault-relative directory for raw annotation bundles.")
      .addText((text) => text
        .setValue(this.plugin.settings.annotationsRoot)
        .onChange(async (value) => {
          this.plugin.settings = { ...this.plugin.settings, annotationsRoot: value };
          await this.plugin.persistSettings();
        }));

    new Setting(containerEl)
      .setName("Profile note")
      .setDesc("Explicit user background note used by analysis.")
      .addText((text) => text
        .setValue(this.plugin.settings.profileNotePath)
        .onChange(async (value) => {
          this.plugin.settings = { ...this.plugin.settings, profileNotePath: value };
          await this.plugin.persistSettings();
        }));

    new Setting(containerEl)
      .setName("Default gamma")
      .setDesc("Weight applied only to prior AI interpretation during re-analysis.")
      .addSlider((slider) => slider
        .setLimits(0, 1, 0.05)
        .setValue(this.plugin.settings.defaultGamma)
        .setDynamicTooltip()
        .onChange(async (value) => {
          this.plugin.settings = { ...this.plugin.settings, defaultGamma: value };
          await this.plugin.persistSettings();
        }));

    this.displayProviderSettings();
  }

  private displayProviderSettings(): void {
    const { containerEl, plugin } = this;
    const { provider } = plugin.settings;
    const choice = providerChoice(provider.providerId);
    const reportError = (error: unknown) => new Notice(error instanceof Error ? error.message : String(error));
    const updateProvider = (patch: Partial<ProviderSettings>) => {
      plugin.settings = { ...plugin.settings, provider: normalizeProvider({ ...plugin.settings.provider, ...patch }) };
      void plugin.persistSettings().catch(reportError);
    };
    const useProvider = (selected: ProviderChoice) => {
      plugin.settings = selectProvider(plugin.settings, selected);
      void plugin.persistSettings().catch(reportError);
      this.display();
    };

    new Setting(containerEl)
      .setName("Analysis provider")
      .setDesc("Service used to analyze PDF annotations with the selected context.")
      .addDropdown((dropdown) => dropdown.addOptions(PROVIDER_NAMES).setValue(choice).onChange((value) => useProvider(value as ProviderChoice)));

    const savedList = containerEl.createDiv();
    let revision = 0;
    const refreshSaved = async () => {
      const request = ++revision;
      const { provider: active, providerProfiles } = plugin.settings;
      const current = providerChoice(active.providerId);
      const connections = await Promise.all((Object.keys(PROVIDER_NAMES) as ProviderChoice[]).map(async (id) => {
        const saved = providerProfiles[id];
        const connection = id === current && saved !== null ? active : saved;
        if (!connection?.endpoint || !connection.model) {
          return null;
        }
        return { id, connection, hasKey: Boolean(await plugin.secrets.getProviderApiKey(connection.providerId)) };
      }));
      if (request !== revision) {
        return;
      }
      const configured = connections.filter((entry) => entry !== null);
      savedList.empty();
      new Setting(savedList).setName("Saved configurations").setHeading();
      if (!configured.length) {
        savedList.createEl("p", { cls: "setting-item-description", text: "Choose a provider and enter its connection details to save a configuration." });
      }
      for (const entry of configured) {
        const { id, connection, hasKey } = entry;
        const isActive = id === current;
        const format = connection.apiFormat === "anthropic" ? "Anthropic Messages" : "OpenAI Chat Completions";
        const keyStatus = hasKey ? "Key saved" : "No API key";
        new Setting(savedList)
          .setName(PROVIDER_NAMES[id])
          .setDesc(`${connection.model} · ${format} · ${keyStatus}`)
          .addButton((button) => {
            button
              .setButtonText("Delete")
              .setDisabled(isActive)
              .setTooltip(isActive ? "Switch providers before deleting this configuration" : "Delete saved configuration")
              .onClick(async () => {
                const before = plugin.settings;
                const next = deleteProviderProfile(before, id);
                if (next === before) {
                  return;
                }
                button.setDisabled(true);
                plugin.settings = next;
                try {
                  await plugin.persistSettings();
                } catch (error) {
                  if (plugin.settings.providerProfiles[id] === null) {
                    plugin.settings = { ...plugin.settings, providerProfiles: { ...plugin.settings.providerProfiles, [id]: before.providerProfiles[id] } };
                  }
                  button.setDisabled(false);
                  reportError(error);
                  return;
                }
                void refreshSaved().catch(reportError);
              });
            button.buttonEl.setAttribute("aria-label", `Delete ${PROVIDER_NAMES[id]}`);
          })
          .addButton((button) => {
            button
              .setButtonText(isActive ? "In use" : "Use")
              .setDisabled(isActive)
              .onClick(() => useProvider(id));
            button.buttonEl.setAttribute("aria-label", isActive ? `${PROVIDER_NAMES[id]} is in use` : `Use ${PROVIDER_NAMES[id]}`);
          });
      }
    };

    new Setting(containerEl)
      .setName("API format")
      .addDropdown((dropdown) => dropdown
        .addOption("anthropic", "Anthropic Messages")
        .addOption("openai", "OpenAI Chat Completions")
        .setValue(provider.apiFormat)
        .onChange((value) => {
          updateProvider({ apiFormat: value === "anthropic" ? "anthropic" : "openai" });
          this.display();
        }));

    if (choice === "minimax-token-plan") {
      new Setting(containerEl)
        .setName("MiniMax region")
        .setDesc("Select the region of your Token Plan account.")
        .addDropdown((dropdown) => dropdown
          .addOption("china", "China mainland")
          .addOption("global", "International")
          .setValue(provider.region)
          .onChange((value) => {
            updateProvider({ region: value === "global" ? "global" : "china" });
            this.display();
          }));
    }

    const endpoint = new Setting(containerEl).setName("API endpoint");
    if (choice === "custom") {
      endpoint
        .setDesc(provider.apiFormat === "anthropic" ? "Enter the full Messages URL." : "Enter the full Chat Completions URL.")
        .addText((text) => {
          text.setValue(provider.endpoint);
          text.inputEl.addEventListener("change", () => {
            updateProvider({ endpoint: text.getValue() });
            void refreshSaved().catch(reportError);
          });
        });
    } else {
      endpoint.setDesc(provider.endpoint);
    }

    new Setting(containerEl)
      .setName("Model")
      .addText((text) => {
        text.setValue(provider.model);
        text.inputEl.addEventListener("change", () => {
          updateProvider({ model: text.getValue() });
          text.setValue(plugin.settings.provider.model);
          void refreshSaved().catch(reportError);
        });
      });

    const credential = new Setting(containerEl)
      .setName("Provider API key")
      .setDesc(choice === "minimax-token-plan"
        ? "Use your MiniMax Token Plan key. It is saved in Obsidian SecretStorage."
        : "Saved in Obsidian SecretStorage.");
    let input: HTMLInputElement;
    const refreshKeyStatus = async () => {
      const saved = await plugin.secrets.getProviderApiKey(provider.providerId);
      input.placeholder = saved ? "Key saved" : "Paste API key";
      await refreshSaved();
    };
    const saveConfiguration = async () => {
      const value = input.value.trim();
      const { model, endpoint } = plugin.settings.provider;
      if (value) {
        await plugin.secrets.setProviderApiKey(value, provider.providerId);
        input.value = "";
      }
      if (providerChoice(plugin.settings.provider.providerId) === choice) {
        plugin.settings = rememberProvider(plugin.settings);
        await plugin.persistSettings();
      }
      await refreshKeyStatus();
      if (model && endpoint) {
        new Notice(`${PROVIDER_NAMES[choice]} configuration saved.`);
      } else if (value) {
        new Notice("API key saved. Enter an endpoint and model to show this configuration.");
      }
    };
    credential
      .addText((text) => {
        input = text.inputEl;
        input.type = "password";
        input.autocomplete = "new-password";
        input.setAttribute("aria-label", "Provider API key");
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            void saveConfiguration().catch(reportError);
          }
        });
      })
      .addButton((button) => button.setButtonText("Save configuration").onClick(() => void saveConfiguration().catch(reportError)))
      .addButton((button) => button
        .setButtonText("Clear key")
        .onClick(() => {
          input.value = "";
          void plugin.secrets.deleteProviderApiKey(provider.providerId).then(refreshKeyStatus).catch(reportError);
        }));

    if (choice === "deepseek") {
      const description = "Send a generated image to check whether the configured model can read its digits.";
      const vision = new Setting(containerEl).setName("Image recognition").setDesc(description);
      vision.addButton((button) => button.setButtonText("Verify image recognition").onClick(async () => {
        button.setDisabled(true);
        vision.setDesc("Checking image recognition…");
        try {
          const config = createProviderConfig(plugin.settings);
          if (!supportsVision(config)) {
            throw new Error("Select deepseek-flash to verify image recognition.");
          }
          const apiKey = await plugin.secrets.getProviderApiKey(config.providerId);
          if (!apiKey) {
            throw new Error("Save your DeepSeek API key first.");
          }
          const expectedCode = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
          const canvas = containerEl.ownerDocument.createElement("canvas");
          canvas.width = 320;
          canvas.height = 120;
          const context = canvas.getContext("2d");
          if (!context) {
            throw new Error("Unable to generate the test image.");
          }
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.fillStyle = "#000";
          context.font = "bold 64px monospace";
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(expectedCode, canvas.width / 2, canvas.height / 2);
          const pngBase64 = canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
          const verified = await new ProviderClient({ config, apiKey })
            .verifyVision(pngBase64, expectedCode, new AbortController().signal);
          vision.setDesc(verified
            ? `${config.model} read the test image correctly.`
            : `${config.model} did not return the digits shown in the test image.`);
        } catch (error) {
          vision.setDesc(error instanceof Error ? error.message : String(error));
        } finally {
          button.setDisabled(false);
        }
      }));
      vision.descEl.setAttribute("role", "status");
    }
    void refreshKeyStatus().catch(reportError);
  }
}
