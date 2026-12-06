export async function chooseLocalFolder(title: string): Promise<string | undefined> {
  const { remote } = require("electron") as {
    remote: {
      getCurrentWindow(): unknown;
      dialog: {
        showOpenDialog(window: unknown, options: { title: string; properties: ["openDirectory"] }):
          Promise<{ canceled: boolean; filePaths: string[] }>;
      };
    };
  };
  const { canceled, filePaths } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
    title,
    properties: ["openDirectory"]
  });
  return canceled ? undefined : filePaths[0];
}
