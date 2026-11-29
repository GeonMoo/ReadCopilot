import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require = createRequire(path.join(process.cwd(),'package.json'));
const hljs = require('highlight.js');
const escape = text => String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function codeLines(source, language, prefix = 'L') {
  const highlighted = hljs.getLanguage(language) ? hljs.highlight(source, {language, ignoreIllegals:true}).value : escape(source);
  const open = [], lines = [];
  let current = '';
  // Preserve multi-line token spans while giving each physical source line its own anchor.
  for (const part of highlighted.split(/(\n|<span\b[^>]*>|<\/span>)/g)) {
    if (part === '\n') { lines.push(current + '</span>'.repeat(open.length)); current = open.join(''); }
    else { if (part.startsWith('<span')) open.push(part); else if (part === '</span>') open.pop(); current += part; }
  }
  lines.push(current + '</span>'.repeat(open.length));
  return lines.map((line, i) => `<span class="code-line" id="${prefix}${i+1}"><a class="line-no" href="#${prefix}${i+1}" aria-label="第 ${i+1} 行">${i+1}</a><span class="line-text">${line}</span></span>`).join('');
}

const [sourceArg, outputArg, mapArg, notebookArg, languageArg] = process.argv.slice(2);
if (!sourceArg || !outputArg || !mapArg || !notebookArg) throw Error('Usage: node render-code.mjs SOURCE OUTPUT MAP NOTEBOOK [LANGUAGE]');
const [source, output, map, notebook] = [sourceArg, outputArg, mapArg, notebookArg].map(p => path.resolve(p));
if (output === source || output === map || output === notebook) throw Error('Output must not overwrite an input');
for (const input of [source,map,notebook]) if (!fs.statSync(input).isFile()) throw Error('Input must be a file');
const support = path.dirname(fileURLToPath(import.meta.url));
const link = target => path.relative(path.dirname(output),target).split(path.sep).map(encodeURIComponent).join('/');
const languages = {'.mjs':'javascript','.js':'javascript','.jsx':'javascript','.ts':'typescript','.tsx':'typescript','.py':'python','.json':'json','.css':'css','.html':'xml','.md':'markdown','.ps1':'powershell','.sh':'bash','.cmd':'dos'};
const language = languageArg || languages[path.extname(source).toLowerCase()] || 'plaintext';
const bytes = fs.readFileSync(source);
const code = bytes.toString('utf8').replace(/\r\n/g,'\n');
const values = {
 SOURCE_LABEL: path.relative(process.cwd(),source).split(path.sep).join('/'),
 CSS_HREF:link(path.join(support,'code-viewer.css')), JS_HREF:link(path.join(support,'code-viewer.js')),
 MAP_HREF:link(map), NOTEBOOK_HREF:link(notebook), RAW_HREF:link(source),
 LANGUAGE:language, LINE_COUNT:code.split('\n').length,
 SHA256:createHash('sha256').update(bytes).digest('hex'), HIGHLIGHT_VERSION:hljs.versionString,
 CODE_ROWS_HTML:codeLines(code,language)
};
const template = fs.readFileSync(path.join(support,'code-viewer.html'),'utf8');
const html = template.replace(/\{\{([A-Z_0-9]+)\}\}/g, (_,key) => {
 if (!(key in values)) throw Error('Unknown template field: '+key);
 return key === 'CODE_ROWS_HTML' ? values[key] : escape(values[key]);
});
fs.mkdirSync(path.dirname(output),{recursive:true});
fs.writeFileSync(output,html);
console.log('Generated highlighted source page ('+values.LINE_COUNT+' lines).');
