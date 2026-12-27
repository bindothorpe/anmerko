import { diffLines } from 'diff';

export interface DiffRow {
  type: 'context' | 'add' | 'remove';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface ToolDiffView {
  body: HTMLElement;
  summary: string;
  added: number;
  removed: number;
}

interface EditSpec {
  oldText: string;
  newText: string;
}

function splitLines(value: string): string[] {
  if (!value) return [];
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function buildDiffRows(oldText: string, newText: string): DiffRow[] {
  const oldNormalized = oldText.replace(/\r\n?/g, '\n');
  const newNormalized = newText.replace(/\r\n?/g, '\n');
  const changes = diffLines(oldNormalized, newNormalized, { timeout: 1500 }) ?? [
    { removed: true, value: oldNormalized },
    { added: true, value: newNormalized },
  ];
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const change of changes) {
    for (const text of splitLines(change.value)) {
      if (change.removed) rows.push({ type: 'remove', oldLine: oldLine++, newLine: null, text });
      else if (change.added) rows.push({ type: 'add', oldLine: null, newLine: newLine++, text });
      else rows.push({ type: 'context', oldLine: oldLine++, newLine: newLine++, text });
    }
  }
  return rows;
}

function parseEditInput(toolName: string, inputJson: string): { filePath: string; edits: EditSpec[]; label: string } | null {
  const name = toolName.toLowerCase();
  if (name !== 'edit' && name !== 'multiedit' && name !== 'write') return null;
  let parsed: unknown;
  try { parsed = JSON.parse(inputJson); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const input = parsed as Record<string, unknown>;
  const filePath = typeof input.file_path === 'string' ? input.file_path
    : typeof input.path === 'string' ? input.path : '';
  if (!filePath) return null;
  if (name === 'write') {
    if (typeof input.content !== 'string') return null;
    return { filePath, edits: [{ oldText: '', newText: input.content }], label: 'Write' };
  }
  const parseEdit = (value: unknown): EditSpec | null => {
    if (!value || typeof value !== 'object') return null;
    const edit = value as Record<string, unknown>;
    const oldText = typeof edit.old_string === 'string' ? edit.old_string
      : typeof edit.oldText === 'string' ? edit.oldText : '';
    const newText = typeof edit.new_string === 'string' ? edit.new_string
      : typeof edit.newText === 'string' ? edit.newText : '';
    return oldText.trim() || newText.trim() ? { oldText, newText } : null;
  };
  if (name === 'multiedit') {
    if (!Array.isArray(input.edits)) return null;
    const edits = input.edits.map(parseEdit).filter((edit): edit is EditSpec => edit !== null);
    if (!edits.length) return null;
    return { filePath, edits, label: 'MultiEdit' };
  }
  const edit = parseEdit(input);
  return edit ? { filePath, edits: [edit], label: 'Edit' } : null;
}

function lineCell(value: number | null, className: string) {
  const cell = document.createElement('span');
  cell.className = className;
  cell.textContent = value === null ? '' : String(value);
  return cell;
}

export function createToolDiff(toolName: string, inputJson: string): ToolDiffView | null {
  const parsed = parseEditInput(toolName, inputJson);
  if (!parsed) return null;
  const body = document.createElement('div');
  body.className = 'chat-diff-body';
  const file = document.createElement('div');
  file.className = 'chat-diff-file';
  file.textContent = parsed.filePath;
  body.append(file);
  let added = 0;
  let removed = 0;
  parsed.edits.forEach((edit, index) => {
    if (parsed.edits.length > 1) {
      const editLabel = document.createElement('div');
      editLabel.className = 'chat-diff-edit';
      editLabel.textContent = `Edit ${index + 1}`;
      body.append(editLabel);
    }
    const table = document.createElement('div');
    table.className = 'chat-diff-table';
    for (const row of buildDiffRows(edit.oldText, edit.newText)) {
      if (row.type === 'add') added++;
      if (row.type === 'remove') removed++;
      const line = document.createElement('div');
      line.className = `chat-diff-line chat-diff-${row.type}`;
      const sign = document.createElement('span');
      sign.className = 'chat-diff-sign';
      sign.textContent = row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' ';
      const code = document.createElement('code');
      code.className = 'chat-diff-code';
      code.textContent = row.text;
      line.append(lineCell(row.oldLine, 'chat-diff-number'), lineCell(row.newLine, 'chat-diff-number'), sign, code);
      table.append(line);
    }
    body.append(table);
  });
  const summary = parsed.edits.length > 1 ? `${parsed.filePath} · ${parsed.edits.length} edits` : parsed.filePath;
  return { body, summary, added, removed };
}


export interface ToolCommandView {
  body: HTMLElement;
  summary: string;
}

export function createToolCommand(toolName: string, inputJson: string): ToolCommandView | null {
  if (toolName.toLowerCase() !== 'bash') return null;
  let parsed: unknown;
  try { parsed = JSON.parse(inputJson); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const input = parsed as Record<string, unknown>;
  if (typeof input.command !== 'string' || !input.command.trim()) return null;
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const body = document.createElement('div');
  body.className = 'chat-command-body';
  const pre = document.createElement('pre');
  pre.className = 'chat-command';
  const prompt = document.createElement('span');
  prompt.className = 'chat-command-prompt';
  prompt.setAttribute('aria-hidden', 'true');
  prompt.textContent = '$';
  const code = document.createElement('code');
  code.className = 'chat-command-text';
  code.textContent = input.command.replace(/\r\n?/g, '\n');
  pre.append(prompt, code);
  body.append(pre);
  return { body, summary: description || input.command.trim().split('\n')[0] };
}
