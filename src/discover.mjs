import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const ignored = new Set(['node_modules', '.git', 'dist']);
const delimiter = /^---[ \t]*$/;
const blankOrComment = /^\s*(?:#|$)/;
const indentation = line => line.match(/^ */)[0].length;

function readBlock(lines, start, end, parentIndent, style) {
  const parts = [];
  let indent;
  let next = start;
  for (; next < end; next++) {
    const line = lines[next];
    if (!line.trim()) {
      parts.push('');
      continue;
    }
    const spaces = indentation(line);
    if (spaces <= parentIndent) break;
    indent ??= spaces;
    if (spaces < indent) break;
    parts.push(line.slice(indent));
  }

  let value = parts.length ? parts.join('\n') + '\n' : '';
  if (style[0] === '>') {
    // Only fold breaks between ordinary lines, not around more-indented text.
    value = value.replace(/^(\S[^\n]*)(\n+)(?=\S)/gm, (_, text, breaks) =>
      text + (breaks.length === 1 ? ' ' : breaks.slice(1)));
  }
  if (style[1] !== '+') {
    value = value.replace(/\n+$/, style[1] === '-' || !value.trim() ? '' : '\n');
  }
  return { value, next };
}

function readQuoted(value) {
  const match = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(?:[ \t]+#.*)?$/.exec(value);
  if (!match) throw new SyntaxError('Invalid quoted scalar');
  const quoted = match[1];
  return quoted[0] === '"' ? JSON.parse(quoted) : quoted.slice(1, -1).replaceAll("''", "'");
}

export function parseFrontmatter(source) {
  const text = source.replace(/^\u{feff}/u, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const lineCount = lines.length - Number(lines.at(-1) === '');
  const frontmatter = {};
  const errors = [];
  const locations = { fields: {}, body: 1 };
  const result = { frontmatter, body: text, lineCount, errors, locations };
  if (!delimiter.test(lines[0])) {
    errors.push({ code: 'MISSING_FRONTMATTER', line: 1, message: 'Missing frontmatter. Start the file with "---".' });
    return result;
  }
  const end = lines.findIndex((line, i) => i > 0 && delimiter.test(line));
  if (end === -1) {
    errors.push({ code: 'UNCLOSED_FRONTMATTER', line: 1, message: 'Missing closing "---" delimiter for frontmatter.' });
    return result;
  }
  result.body = lines.slice(end + 1).join('\n');
  locations.body = end + 2;

  const stack = [{ indent: 0, fields: frontmatter }];
  for (let i = 1; i < end; i++) {
    const raw = lines[i];
    if (blankOrComment.test(raw)) continue;
    const line = i + 1;
    const indent = indentation(raw);
    while (indent < stack.at(-1).indent) stack.pop();
    const { fields } = stack.at(-1);
    if (indent !== stack.at(-1).indent || raw[indent] === '\t') {
      errors.push({ code: 'INVALID_INDENT', line, message: 'Inconsistent indentation. Use spaces to align fields.' });
      continue;
    }
    const match = /^([\p{L}\p{N}_.\/-]+)[ \t]*:(?:[ \t]+(.*))?$/u.exec(raw.slice(indent));
    if (!match || match[1] === '__proto__') {
      errors.push({ code: 'INVALID_FIELD', line, message: 'Expected a field in key: value format.' });
      continue;
    }
    const key = match[1];
    if (Object.hasOwn(fields, key)) {
      errors.push({ code: 'DUPLICATE_KEY', line, message: `Duplicate field: ${key}.` });
      continue;
    }
    if (indent === 0) locations.fields[key] = line;
    const scalar = (match[2] ?? '').trimEnd();
    if (/^["']/.test(scalar)) {
      try {
        fields[key] = readQuoted(scalar);
      } catch {
        errors.push({ code: 'INVALID_QUOTE', line, message: `Invalid quotes or escape sequence in ${key}.` });
      }
      continue;
    }

    const value = scalar.replace(/(?:^|[ \t])#.*/, '').trimEnd();
    if (!value) {
      let next = i + 1;
      while (next < end && blankOrComment.test(lines[next])) next++;
      const childIndent = indentation(lines[next]);
      if (childIndent > indent) {
        fields[key] = {};
        stack.push({ indent: childIndent, fields: fields[key] });
      } else {
        fields[key] = '';
      }
    } else if (/^[|>][+-]?$/.test(value)) {
      const block = readBlock(lines, i + 1, end, indent, value);
      fields[key] = block.value;
      i = block.next - 1;
    } else if (/:(?:[ \t]|$)/.test(value)) {
      errors.push({ code: 'UNQUOTED_COLON', line, message: `${key} contains an unquoted ": ". Quote the entire value or use a | or > block.` });
    } else {
      fields[key] = value;
    }
  }
  return result;
}

function markdownLinkLines(body, firstLine) {
  const paths = new Map();
  let lineNumber = firstLine - 1;
  const inline = /\[[^\[\]]*\]\(\s*(?:<([^>]+)>|((?:[^\s()\\]|\\.|\([^()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;
  const definition = /^ {0,3}\[[^\[\]]+\]:\s*(?:<([^>]+)>|(\S+))/;
  function addPath(match) {
    const path = (match[1] ?? match[2]).split(/[?#]/, 1)[0].replace(/\\([()])/g, '$1');
    if (path && !/^(?:[a-z][\w+.-]*:|[\/\\]|~\/)/i.test(path) && !paths.has(path)) {
      paths.set(path, lineNumber);
    }
  }

  let fence;
  for (const line of body.split('\n')) {
    lineNumber++;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const prose = line.replace(/(`+).*?\1/g, '');
    const ref = definition.exec(prose);
    if (ref) addPath(ref);
    for (const match of prose.matchAll(inline)) {
      // This literal pair is a Markdown template, not a file reference.
      if (match[0] !== '[Title](URL)') addPath(match);
    }
  }
  return paths;
}

export function extractMarkdownLinks(body) {
  return [...markdownLinkLines(body, 1).keys()];
}

export function readSkill(filePath) {
  const source = readFileSync(filePath, 'utf8');
  const parsed = parseFrontmatter(source);
  parsed.locations.links = markdownLinkLines(parsed.body, parsed.locations.body);
  const dirName = basename(dirname(filePath));
  const name = parsed.frontmatter.name;
  return {
    name: typeof name === 'string' && name.trim() ? name : dirName,
    dirName,
    filePath,
    ...parsed,
    markdownLinks: [...parsed.locations.links.keys()],
    source,
  };
}

export function discoverSkills(root = '.') {
  const files = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (ignored.has(entry.name) || (basename(dir) === 'test' && entry.name === 'fixtures')) continue;
        visit(path);
      } else if (entry.isFile() && entry.name === 'SKILL.md') {
        files.push(path);
      }
    }
  }
  visit(resolve(root));
  return files.sort().map(readSkill);
}
