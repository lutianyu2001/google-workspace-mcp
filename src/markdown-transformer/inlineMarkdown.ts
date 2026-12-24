// src/markdown-transformer/inlineMarkdown.ts
//
// Writes a paragraph's styled text as markdown that is read back as the same text. Markdown
// does not take marks everywhere (not with a space inside them, nor after punctuation in the
// middle of a word), and marks it does not take would end up in the document as text. So the
// result is checked with the parser that reads it back, and what it would misread is written
// another way: characters are escaped and, where nothing else helps, a style is left out.

import type Token from 'markdown-it/lib/token.mjs';
import { createParser } from './parser.js';

export interface StyledRun {
  text: string;
  link?: string;
  underline?: boolean;
  strikethrough?: boolean;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

// Outermost first where several cover the same text
const STYLES = ['link', 'underline', 'strikethrough', 'bold', 'italic'] as const;
type Style = (typeof STYLES)[number];

const parser = createParser();

/**
 * @param runs - The paragraph's text, split where its style changes
 * @param prefix - What makes the block a heading or list item ('## ', '- '), else ''
 */
export function runsToMarkdown(runs: StyledRun[], prefix: string): string {
  const styled = movePunctuation(mergeRuns(runs));
  const plain = styled.map(({ text }) => ({ text }));
  const plainMarkdown =
    writeChecked(plain, prefix) ?? render(plain, STYLES, { italic: '*', escape: false }).trim();
  const complete = writeChecked(styled, prefix);
  if (complete !== null) return complete;

  // Add the styles back piece by piece, leaving out those that cannot be written
  let best = plainMarkdown;
  let current: StyledRun[] = plain;
  const accept = (candidate: StyledRun[]): boolean => {
    const markdown = writeChecked(candidate, prefix);
    if (markdown === null) return false;
    best = markdown;
    current = candidate;
    return true;
  };
  const addStyles = (start: number, end: number): void => {
    const inRange = (index: number) => index >= start && index < end;
    if (accept(current.map((run, i) => (inRange(i) ? styled[i] : run)))) return;
    if (end - start > 1) {
      const middle = Math.floor((start + end) / 2);
      addStyles(start, middle);
      addStyles(middle, end);
      return;
    }
    for (const style of [...STYLES].reverse()) {
      const reduced = { ...styled[start], [style]: undefined };
      if (accept(current.map((run, i) => (i === start ? reduced : run)))) return;
    }
  };
  if (styled.length > 0) addStyles(0, styled.length);
  return best;
}

// --- Preparing the runs ---

const sameStyle = (a: StyledRun, b: StyledRun): boolean =>
  !a.code === !b.code && STYLES.every((style) => (a[style] || false) === (b[style] || false));

function mergeRuns(runs: StyledRun[]): StyledRun[] {
  const merged: StyledRun[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (!run.text) continue;
    if (last && sameStyle(last, run)) last.text += run.text;
    else merged.push({ ...run });
  }
  return merged;
}

const isPunctuation = (char: string): boolean =>
  parser.utils.isPunctChar(char) || parser.utils.isMdAsciiPunct(char.charCodeAt(0));
const isWordCharacter = (char: string | undefined): boolean =>
  char !== undefined && !/\s/.test(char) && !isPunctuation(char);

/**
 * Between punctuation and a word character, a mark is not taken when the punctuation is on
 * its inner side (**note:**text). That punctuation joins the run on the other side.
 */
function movePunctuation(runs: StyledRun[]): StyledRun[] {
  const result = runs.map((run) => ({ ...run }));
  const hasMark = (run: StyledRun, other: StyledRun) =>
    (['strikethrough', 'bold', 'italic'] as const).some((style) => run[style] && !other[style]);

  for (let i = 0; i + 1 < result.length; i++) {
    const left = result[i];
    const right = result[i + 1];
    if (left.code || right.code || left.link !== right.link) continue;
    if (!left.underline !== !right.underline) continue;

    const leftText = [...left.text];
    const rightText = [...right.text];
    if (hasMark(left, right) && isWordCharacter(rightText[0])) {
      let end = leftText.length;
      while (end > 0 && isPunctuation(leftText[end - 1])) end--;
      left.text = leftText.slice(0, end).join('');
      right.text = leftText.slice(end).join('') + right.text;
    } else if (hasMark(right, left) && isWordCharacter(leftText[leftText.length - 1])) {
      let start = 0;
      while (start < rightText.length && isPunctuation(rightText[start])) start++;
      left.text += rightText.slice(0, start).join('');
      right.text = rightText.slice(start).join('');
    }
  }
  return mergeRuns(result);
}

// --- Writing ---

interface WriteOptions {
  /** '_' keeps italic apart from bold next to it, but is not taken inside a word. */
  italic: '*' | '_';
  escape: boolean;
}

function render(
  runs: StyledRun[],
  styles: readonly Style[],
  options: WriteOptions,
  atStart = true
): string {
  let markdown = '';
  let index = 0;
  while (index < runs.length) {
    // The style that goes on longest encloses the others
    let outer: Style | undefined;
    let end = index;
    for (const style of styles) {
      const value = runs[index][style];
      if (!value) continue;
      let styleEnd = index + 1;
      while (styleEnd < runs.length && runs[styleEnd][style] === value) styleEnd++;
      if (styleEnd > end) [outer, end] = [style, styleEnd];
    }

    const isFirst = atStart && index === 0;
    if (!outer) {
      markdown += renderText(runs[index], options.escape, isFirst);
      index++;
      continue;
    }
    const inner = render(
      runs.slice(index, end),
      styles.filter((style) => style !== outer),
      options,
      isFirst
    );
    const [, before, text, after] = inner.match(/^(\s*)([^]*?)(\s*)$/)!;
    markdown += text ? before + mark(text, outer, runs[index], options) + after : inner;
    index = end;
  }
  return markdown;
}

function mark(text: string, style: Style, run: StyledRun, options: WriteOptions): string {
  switch (style) {
    case 'link':
      return `[${text}](${/[\s()<>]/.test(run.link!) ? `<${run.link!.replace(/[<>]/g, '\\$&')}>` : run.link})`;
    case 'underline':
      return `<u>${text}</u>`;
    case 'strikethrough':
      return `~~${text}~~`;
    case 'bold':
      return `**${text}**`;
    case 'italic':
      return `${options.italic}${text}${options.italic}`;
  }
}

function renderText({ text, code }: StyledRun, escape: boolean, atStart: boolean): string {
  if (code) {
    const [, before, content, after] = text.match(/^(\s*)([^]*?)(\s*)$/)!;
    if (!content) return text;
    const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((ticks) => ticks.length));
    const fence = '`'.repeat(longest + 1);
    const padding = /^`|`$/.test(content) ? ' ' : '';
    return `${before}${fence}${padding}${content}${padding}${fence}${after}`;
  }
  if (!escape) return text;

  const escaped = text.replace(/[\\`*_~[\]<&#]/g, '\\$&').replace(/:\/\//g, ':\\//');
  // At the start of a block, also what would make it a list, a quote or a rule
  return atStart ? escaped.replace(/^(\s*)([-+>=|]|\d+(?=[.)]))/, escapeBlockStart) : escaped;
}

function escapeBlockStart(_match: string, space: string, start: string): string {
  return /\d/.test(start) ? `${space}${start}\\` : `${space}\\${start}`;
}

// --- Checking ---

/** The runs as markdown, or null when no way of writing them is read back as they are. */
function writeChecked(runs: StyledRun[], prefix: string): string | null {
  const expected = describeRuns(runs);
  for (const escape of [false, true]) {
    for (const italic of runs.some((run) => run.italic) ? (['*', '_'] as const) : ['*' as const]) {
      const markdown = render(runs, STYLES, { italic, escape }).trim();
      if (describeMarkdown(markdown, prefix) === expected) return markdown;
    }
  }
  return null;
}

/** Text and the style of every character that is not a space, in a form to compare. */
function describeRuns(runs: StyledRun[]): string {
  const text = runs.map((run) => run.text).join('');
  const styles = runs.flatMap((run) => {
    const style = JSON.stringify([
      run.link ? parser.normalizeLink(run.link) : '',
      ...STYLES.slice(1).map((name) => Boolean(run[name])),
      Boolean(run.code),
    ]);
    return [...run.text].filter((char) => !/\s/.test(char)).map(() => style);
  });
  return JSON.stringify([text.trim(), styles]);
}

function describeMarkdown(markdown: string, prefix: string): string | null {
  const tokens = parser.parse(prefix + markdown, {});
  if (blockShape(tokens) !== blockShape(parser.parse(markdown ? `${prefix}x` : '', {})))
    return null;

  const runs: StyledRun[] = [];
  const style: Omit<StyledRun, 'text'> = {};
  for (const token of tokens.find(({ type }) => type === 'inline')?.children ?? []) {
    switch (token.type) {
      case 'text':
        runs.push({ ...style, text: token.content });
        break;
      case 'code_inline':
        runs.push({ ...style, text: token.content, code: true });
        break;
      case 'link_open':
        // A bare address is made a link when it is written, whatever is done here
        if (token.markup !== 'linkify') style.link = token.attrGet('href') ?? undefined;
        break;
      case 'link_close':
        style.link = undefined;
        break;
      case 'strong_open':
      case 'strong_close':
        style.bold = token.type === 'strong_open';
        break;
      case 'em_open':
      case 'em_close':
        style.italic = token.type === 'em_open';
        break;
      case 's_open':
      case 's_close':
        style.strikethrough = token.type === 's_open';
        break;
      case 'underline_open':
      case 'underline_close':
        style.underline = token.type === 'underline_open';
        break;
      default:
        return null;
    }
  }
  return describeRuns(runs);
}

const blockShape = (tokens: Token[]): string => tokens.map(({ type, tag }) => type + tag).join();
