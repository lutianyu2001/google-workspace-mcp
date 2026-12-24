// src/markdown-transformer/parser.ts
//
// The markdown both directions agree on: the writer converts what this parser finds, and the
// reader checks with it that what it writes will be read back as the text it came from.

import MarkdownIt from 'markdown-it';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';

export function createParser(): MarkdownIt {
  const parser = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
    breaks: false,
    xhtmlOut: false,
  });

  // Markdown has no underline, so <u>...</u> stands for it: the only HTML that is understood.
  parser.inline.ruler.before('autolink', 'underline', tokenizeUnderline);
  parser.inline.ruler2.before('fragments_join', 'underline', pairUnderline);
  return parser;
}

const UNDERLINE_TAGS = { '<u>': 'underline_open', '</u>': 'underline_close' } as const;

function tokenizeUnderline(state: StateInline, silent: boolean): boolean {
  for (const [tag, type] of Object.entries(UNDERLINE_TAGS)) {
    if (!state.src.startsWith(tag, state.pos) || state.pos + tag.length > state.posMax) continue;
    if (!silent) state.push(type, 'u', 0).content = tag;
    state.pos += tag.length;
    return true;
  }
  return false;
}

/** Turns tags without a counterpart back into the text they are. */
function pairUnderline(state: StateInline): boolean {
  const unpaired: typeof state.tokens = [];
  for (const token of state.tokens) {
    if (token.type === 'underline_open') {
      unpaired.push(token);
    } else if (token.type === 'underline_close') {
      if (unpaired[unpaired.length - 1]?.type === 'underline_open') unpaired.pop();
      else unpaired.push(token);
    }
  }
  for (const token of unpaired) {
    token.type = 'text';
    token.tag = '';
  }
  return unpaired.length > 0;
}
