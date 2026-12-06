# ReadCopilot

[简体中文](README-zh.md)

Read and annotate documents in Obsidian with highlights, underlines, and region captures. Ask AI to explain a passage or figure, follow up on the same annotation, and save useful answers alongside it. Turn questions that span several documents into Markdown notes with links back to the evidence.

![PDF workbench with underlined passages and the annotation sidebar](docs/images/pdf-workbench.png)

## Installation

Version `0.1.1` requires Obsidian Desktop `1.11.4` or later.

### Community plugins

Once ReadCopilot is listed, open **Settings → Community plugins → Browse**, search for **ReadCopilot**, then select **Install** and **Enable**. While the listing is unavailable, install from the GitHub release below.

### Install from GitHub

1. Download `main.js`, `manifest.json`, and `styles.css` from the [0.1.1 release](https://github.com/GeonMoo/ReadCopilot/releases/tag/0.1.1).
2. Put the three files in `<Vault>/.obsidian/plugins/pdf-contextual-annotation-agent/`. If your vault uses a custom configuration directory, use it in place of `.obsidian`.
3. Reload Obsidian. Open **Settings → Community plugins**, turn off **Restricted mode** if enabled, and enable **ReadCopilot**.

### Build from source

1. Run these commands in the project directory.

   ```sh
   npm ci
   npm run build
   ```

2. Use the `main.js`, `manifest.json`, and `styles.css` in `dist/` and follow the manual installation steps above.

## Getting started

1. Run **ReadCopilot: Open document** from the command palette, or right-click a document in the file explorer and choose **Open in ReadCopilot**. The **ReadCopilot: Open document** button in the left ribbon can also find files in your vault or open a URL.
2. Select text and press `U` to underline it or `H` to highlight it. In a PDF, press `R` to capture a region around a formula, figure, or complex layout.
3. Click a mark in the document to jump to its annotation in the sidebar. Once AI is configured, open **Conclusion** for an explanation, or right-click the mark and select **Chat with this** to ask a follow-up question.

ReadCopilot saves annotations to your vault before requesting an AI explanation. If the request fails, you can return to the original annotation later.

![A captured PDF region containing equations, with its preview and Conclusion in the sidebar](docs/images/region-annotation.png)

## Reading and annotating

| Document | Reading and annotation features |
| --- | --- |
| PDF | Underlines, highlights, region captures, fit-to-width, and zoom in the ReadCopilot workbench. |
| Markdown and TXT | Select and mark text in reading mode. Markdown retains headings, lists, code blocks, and tables. |
| HTML and HTM | Annotate the static content displayed in the reader, including text, tables, and images. Online pages must provide static content. |
| Word (DOC and DOCX) | On Obsidian Desktop for Windows, a local Microsoft Word installation generates a PDF preview that supports underlines, highlights, and region captures. |
| Online PDF and HTML | Run **Open URL document** with a public HTTP(S) URL. The vault saves a `.readlink` file containing the URL. Reopen it to load the document and restore saved annotations. |

- **Keyboard shortcuts.** Press `1`–`5` to choose an annotation color, `C` for the cursor, `D` to switch to panning, or `T` to toggle the annotation sidebar in the PDF workbench. Change the bindings under **Hotkeys** in the plugin settings.
- **Export reading notes.** In the desktop PDF workbench, the download menu offers **Annotations and conclusions (Markdown)** for a page-ordered export of excerpts, captures, conclusions, and appendices. **Analysis article (AI, Markdown)** uses the configured AI to write a Chinese paper analysis with links to cited excerpts, pages, and screenshots. When sharing an export that includes screenshots, keep the adjacent `captures/` folder with the Markdown file.
- **Rename documents.** Right-click a document and choose **Renamed with ReadCopilot** to rename it in place using the `title_year_author` format. When metadata is missing, the configured AI service extracts it from the beginning of the document.
- **Open PDFs from the file explorer.** Enable **Open PDFs on single click** to open PDFs in the workbench with one click. The option is off by default.

## AI setup

Go to **Settings → ReadCopilot → Analysis mode** and choose a mode.

| Mode | Setup |
| --- | --- |
| **API** | Under **Analysis provider**, select **MiniMax Token Plan**, **DeepSeek API**, or **Custom**. Check the **Model**, then enter and save the **Provider API key**. For a custom service, select **Anthropic Messages** or **OpenAI Chat Completions** and enter the full request URL. |
| **Harness** | On Obsidian Desktop, choose **Codex** or **Claude Code**. Install the corresponding CLI and sign in with `codex login` or `claude auth login`. Leave **Executable path** blank to use Obsidian's `PATH`. Leave **Model** blank to use the CLI default. |

To include a region capture in an AI request, use a model that accepts image input. With DeepSeek, **Verify image recognition** tests the configured endpoint and model. With Harness and a text-only model, turn off **Send region captures**.

Set **Profile note** to a note in your vault. It defaults to `Agent Profile.md`. You can describe what you are studying, what you already know, and which terms you prefer. ReadCopilot uses the note when generating a Conclusion.

![ReadCopilot settings showing Harness mode configured for Claude Code](docs/images/ai-settings.png)

## Ask about an annotation

- **Conclusion** stores the current explanation. You can edit or regenerate it. Use **版本历史** (Version history) to see older explanations and **引用明细** (References) to see the sources used.
- **Chat with this** lets you ask follow-up questions about the same annotation. Turn on **Search full document** to find other passages in the current document, or **Use reading trail** to draw on recently read documents.
- **Add to conclusion** saves a note from the annotation menu or a question and answer from the chat dialog. Saved content goes into the Conclusion's `appendix` and is kept when the explanation is regenerated.

![Annotation chat showing a follow-up answer and the full-document search, reading trail, and save controls](docs/images/annotation-chat.png)

## Turn a cross-document question into a knowledge note

1. Run **Create knowledge map** from the command palette and enter a question. ReadCopilot searches the vault's annotations, past Conclusions, and existing knowledge notes. Use **Add a vault note** to include a specific note.
2. Check the sources in the draft and refine it through conversation. Click **Accept draft** to save it as a Markdown note in `Knowledge Maps/` with Obsidian wikilinks to its sources.
3. Use **Update knowledge map** to review a note and choose which changes to accept. By default, manually edited passages are preserved. Use **View knowledge map history** to see earlier accepted versions and their source snapshots.

In Obsidian's Graph view, ReadCopilot labels annotation, explanation, and reference nodes with their type and an excerpt to help you follow the links back to the evidence.

## Where data is stored

| Content | Default location |
| --- | --- |
| Original annotations, locations, and captures | `PDF Notes/<document hash>/annotations/<annotation ID>/` contains `annotation.md`, `metadata.json`, and captures. Change the vault-relative root with **Annotations root**. |
| Explanations and references | The annotation's `analysis/` folder contains the current Conclusion in `analysis.md`, source details in `references.md`, and previous versions in `history/`. |
| Knowledge notes | Markdown notes in `Knowledge Maps/`. |
| Reading trail and knowledge snapshots | `reading-trail.json` and `knowledge-snapshots/` in the plugin directory. |

Original annotations and generated results are saved in your vault. In API mode, AI requests send selected context to your configured endpoint. In Harness mode, the local CLI passes that context to its model service. The feature and settings determine whether a request includes a screenshot, your profile note, recent reading excerpts, or sources for a knowledge note. API keys are stored in Obsidian's SecretStorage. Harness uses the CLI's sign-in state or environment variables.

Local reading and annotation work without an AI account. AI features may require a separate provider account, API key, or paid plan. Opening a URL contacts the document host and, for HTML, may load images from remote hosts. Harness and Word preview use local programs and temporary files outside the vault. Markdown export writes to the folder you choose.

## Troubleshooting

- **ReadCopilot is missing from the plugin list.** Check the plugin directory name and the three installation files, then reload Obsidian.
- **An annotation stays on Queued for analysis.** In API mode, check the endpoint, API format, model, and saved key. In Harness mode, check that Obsidian can find the CLI and that the CLI can complete a non-interactive request. Saved annotations are still available in the vault.
- **The profile note is missing.** Enter a path relative to your vault, such as `Research/Agent Profile.md`.

## Development

```sh
npm ci
npm test
npm run build
```

The build includes TypeScript type checking. See the design notes on [bounded context retrieval](docs/adr/0001-bounded-context-retrieval-on-reanalysis.md), [the reading trail](docs/adr/0002-vault-reading-trail.md), [knowledge nodes](docs/adr/0003-vault-knowledge-nodes.md), and [source snapshots](docs/adr/0004-material-snapshots.md).

## License

[MIT](LICENSE)
