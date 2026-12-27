// Small, safe Markdown renderer for Chat messages. It builds DOM nodes with
// textContent only, so agent output can never inject HTML into the sidebar.
const ESCAPABLE = new Set('\\`*_{}[]()#+-.!|>~'.split(''));

function isWordChar(value: string | undefined) {
  return !!value && /[A-Za-z0-9]/.test(value);
}

function renderInline(text: string, parent: HTMLElement) {
  let buffer = '';
  const flush = () => {
    if (buffer) {
      parent.append(document.createTextNode(buffer));
      buffer = '';
    }
  };
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\' && i + 1 < text.length && ESCAPABLE.has(text[i + 1])) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (char === '`') {
      let ticks = i;
      while (text[ticks] === '`') ticks++;
      const length = ticks - i;
      const fence = '`'.repeat(length);
      const end = text.indexOf(fence, ticks);
      if (end >= ticks) {
        let code = text.slice(ticks, end);
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        flush();
        const element = document.createElement('code');
        element.textContent = code;
        parent.append(element);
        i = end + length;
        continue;
      }
    }
    if (char === '*' || char === '_' || char === '~') {
      const double = text.slice(i, i + 2) === char + char;
      if (!double && char === '~') {
        buffer += char;
        i++;
        continue;
      }
      if (char === '_' && isWordChar(text[i - 1])) {
        buffer += char;
        i++;
        continue;
      }
      const marker = double ? char + char : char;
      const start = i + marker.length;
      const end = text.indexOf(marker, start);
      if (end > start && !/\s/.test(text[start]) && !/\s/.test(text[end - 1])) {
        if (char === '_' && isWordChar(text[end + marker.length])) {
          buffer += char;
          i++;
          continue;
        }
        flush();
        const element = document.createElement(double ? (char === '~' ? 'del' : 'strong') : 'em');
        renderInline(text.slice(start, end), element);
        parent.append(element);
        i = end + marker.length;
        continue;
      }
    }
    if (char === '[') {
      const close = text.indexOf('](', i + 1);
      const end = close > i + 1 ? text.indexOf(')', close + 2) : -1;
      if (close > i + 1 && end > close + 2) {
        const href = text.slice(close + 2, end).trim();
        if (/^(?:https?:\/\/|mailto:)/i.test(href) && !/\s/.test(href)) {
          flush();
          const link = document.createElement('a');
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          renderInline(text.slice(i + 1, close), link);
          parent.append(link);
          i = end + 1;
          continue;
        }
      }
    }
    if (char === '\n') {
      flush();
      parent.append(document.createElement('br'));
      i++;
      continue;
    }
    buffer += char;
    i++;
  }
  flush();
}

function isBlockStart(line: string) {
  return /^ {0,3}(`{3,}|~{3,})/.test(line)
    || /^ {0,3}#{1,6}\s+/.test(line)
    || /^ {0,3}>/.test(line)
    || /^( {0,3})([-*+]|\d+[.)])\s+/.test(line);
}

function renderBlocks(lines: string[], root: HTMLElement | DocumentFragment) {
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (fence) {
      const character = fence[1][0];
      const minimum = fence[1].length;
      const closing = new RegExp(`^ {0,3}${character === '`' ? '`' : '~'}{${minimum},}\\s*$`);
      const code: string[] = [];
      let j = i + 1;
      while (j < lines.length && !closing.test(lines[j])) { code.push(lines[j]); j++; }
      const pre = document.createElement('pre');
      const element = document.createElement('code');
      if (fence[2]) element.dataset.language = fence[2].slice(0, 30);
      element.textContent = code.join('\n');
      pre.append(element);
      root.append(pre);
      i = j < lines.length ? j + 1 : j;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const element = document.createElement(`h${heading[1].length}`);
      renderInline(heading[2], element);
      root.append(element);
      i++;
      continue;
    }
    if (/^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      root.append(document.createElement('hr'));
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^ {0,3}> ?/, ''));
        i++;
      }
      const quote = document.createElement('blockquote');
      renderBlocks(quoted, quote);
      root.append(quote);
      continue;
    }
    const item = /^( {0,3})([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const match = /^( {0,3})([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!match) {
          if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && list.lastElementChild) {
            list.lastElementChild.append(document.createElement('br'));
            renderInline(lines[i].trim(), list.lastElementChild as HTMLElement);
            i++;
            continue;
          }
          break;
        }
        if (/\d/.test(match[2]) !== ordered) break;
        const li = document.createElement('li');
        renderInline(match[3], li);
        list.append(li);
        i++;
      }
      root.append(list);
      continue;
    }
    const paragraph = [line];
    let j = i + 1;
    while (j < lines.length && lines[j].trim() && !isBlockStart(lines[j])) {
      paragraph.push(lines[j]);
      j++;
    }
    const element = document.createElement('p');
    renderInline(paragraph.join('\n'), element);
    root.append(element);
    i = j;
  }
}

export function renderChatMarkdown(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  renderBlocks(text.replace(/\r\n?/g, '\n').split('\n'), fragment);
  return fragment;
}
