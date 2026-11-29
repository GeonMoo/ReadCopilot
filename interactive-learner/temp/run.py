"""Launch or execute one tutorial using this Python; no global kernel installation."""
import argparse
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
from urllib.parse import unquote, urlsplit, quote


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.links, self.ids = [], set()
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if values.get("id"):
            if values["id"] in self.ids:
                raise ValueError(f"Duplicate HTML id: {values['id']}")
            self.ids.add(values["id"])
        for key in ("href", "src"):
            if values.get(key):
                self.links.append(values[key])


def check_link(base, href):
    url = urlsplit(href)
    if url.scheme or url.netloc:
        return  # Offline validation only.
    target = (base.parent / unquote(url.path)).resolve() if url.path else base
    if not target.exists():
        raise ValueError(f"Missing link from {base.name}: {href}")
    anchor = unquote(url.fragment)
    if anchor and target.suffix.lower() in (".html", ".htm"):
        if anchor not in Page(target.read_text(encoding="utf-8")).ids:
            raise ValueError(f"Missing HTML anchor: {href}")
    elif anchor and re.fullmatch(r"L[1-9]\d*", anchor) and target.is_file():
        if int(anchor[1:]) > len(target.read_text(encoding="utf-8").splitlines()):
            raise ValueError(f"Source line out of range: {href}")


def check_artifacts(book, notebook, page):
    for cell in book.cells:
        if cell.cell_type == "markdown":
            # Deliberately supports the inline link syntax used by lesson.md.
            for href in re.findall(r"\]\((<[^>]+>|[^\s)]+)\)", cell.source):
                check_link(notebook, href.strip("<>"))
    if page:
        for href in Page(page.read_text(encoding="utf-8")).links:
            check_link(page, href)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("notebook", type=Path)
    parser.add_argument("--map", type=Path)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--timeout", type=int, default=90)
    parser.add_argument("--port", type=int, default=8888)
    args = parser.parse_args()
    notebook = args.notebook.resolve(strict=True)
    page = args.map.resolve(strict=True) if args.map else None
    support = notebook.parent / "temp"
    local = support / ".jupyter"
    kernel = local / "kernels" / "interactive-learn"
    kernel.mkdir(parents=True, exist_ok=True)
    (kernel / "kernel.json").write_text(json.dumps({
        "argv": [sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": f"Interactive Learn ({Path(sys.prefix).name})", "language": "python",
    }), encoding="utf-8")
    os.environ["JUPYTER_PATH"] = str(local) + os.pathsep + os.environ.get("JUPYTER_PATH", "")
    runtime = Path(tempfile.mkdtemp(prefix="jupyter-runtime-", dir=support))
    for name, relative in {"IPYTHONDIR": "ipython",
                           "JUPYTERLAB_WORKSPACES_DIR": "lab/workspaces",
                           "JUPYTERLAB_SETTINGS_DIR": "lab/user-settings"}.items():
        os.environ[name] = str(local / relative)
    os.environ["JUPYTER_RUNTIME_DIR"] = str(runtime)
    import nbformat
    book = nbformat.read(notebook, as_version=4)
    nbformat.validate(book)
    check_artifacts(book, notebook, page)
    book.metadata.kernelspec = {"name": "interactive-learn", "display_name": "Interactive Learn", "language": "python"}
    if args.verify:
        from nbconvert.preprocessors import ExecutePreprocessor
        ExecutePreprocessor(timeout=args.timeout, kernel_name="interactive-learn", allow_errors=False).preprocess(
            book, {"metadata": {"path": str(notebook.parent)}})
        print(f"PASS: executed {sum(c.cell_type == 'code' and bool(c.source.strip()) for c in book.cells)} code cells; local links checked; selected Python environment")
    # A failed execution never replaces the user's notebook with partial results.
    pending = support / (notebook.name + ".pending")
    nbformat.write(book, pending)
    pending.replace(notebook)
    if not args.verify:
        if os.name == "nt":
            # Node can treat jupyter_builder's bundled .js as ESM; .cjs keeps its require() calls valid.
            from jupyterlab import commands
            yarn = Path(commands.YARN_PATH)
            cjs = support / "jupyter-yarn.cjs"
            if not cjs.exists() or cjs.stat().st_mtime < yarn.stat().st_mtime:
                shutil.copy2(yarn, cjs)
            commands.YARN_PATH = str(cjs)
        from jupyterlab.labapp import main as lab
        root = notebook.parent.parent
        lab([f"--ServerApp.root_dir={root}", "--ServerApp.ip=127.0.0.1",
             f"--ServerApp.port={args.port}",
             f"--FileCheckpoints.checkpoint_dir={support / '.ipynb_checkpoints'}",
             f"--LabApp.default_url=/lab/tree/{quote(notebook.relative_to(root).as_posix())}"])


if __name__ == "__main__":
    main()
