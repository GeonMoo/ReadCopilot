# Disposable Obsidian Smoke Vault

Run `node tests/fixtures/obsidian-vault/generate-smoke-vault.mjs` after `npm run build`.

The generator recreates `tests/fixtures/obsidian-vault/generated` from workspace-local files only:

- `.obsidian/plugins/pdf-contextual-annotation-agent/{manifest.json,main.js,styles.css}`
- `.obsidian/community-plugins.json` enabling only this plugin
- `PDF Fixtures/*.pdf`
- `SMOKE-MARKER.md` with the plugin command ID, view type, and DOM hooks

The generated vault is disposable and must be used instead of any user vault for GUI smoke checks.
