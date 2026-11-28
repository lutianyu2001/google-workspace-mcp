// src/authPrompt.ts
//
// Terminal side of the `auth` subcommand, for authorizing from another device.
//
// Google only redirects an OAuth client back to a loopback address, so the
// browser that approves the request must run on the machine that listens for the
// callback. On a headless server that machine has no browser. Instead, the user
// opens the URL anywhere, lets the browser land on the (unreachable)
// http://localhost:<port>/?code=... page, and pastes that address here; the code
// in it is exchanged exactly as if the callback had arrived. The loopback
// callback keeps working alongside, for a browser on the same machine.
//
// Pressing c copies the URL to the clipboard of the terminal the user is sitting
// at (OSC 52), which also works over ssh.

import { spawnSync } from 'child_process';

// ---------------------------------------------------------------------------
// Pasted callback address
// ---------------------------------------------------------------------------

export type CallbackInput = { code: string } | { error: string } | { invalid: string };

/**
 * Reads the address the browser ended on after the consent screen.
 *
 * Returns the authorization code, the error Google reported (the user denied
 * access, say), or why the input is not such an address.
 */
export function parseCallbackInput(input: string, expectedState: string): CallbackInput {
  const text = input.trim();
  if (!text) return { invalid: 'Nothing was pasted.' };

  let url: URL;
  try {
    // Some browsers show the address without its scheme.
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return { invalid: 'That is not an address.' };
  }

  const error = url.searchParams.get('error');
  if (error) return { error };

  const code = url.searchParams.get('code');
  if (!code) {
    return {
      invalid:
        'That address has no "code" parameter. Paste the address the browser went to after you ' +
        'approved access (it starts with http://localhost), not the authorization URL.',
    };
  }
  if (url.searchParams.get('state') !== expectedState) {
    return {
      invalid:
        'That address belongs to another authorization attempt (its "state" does not match). ' +
        'Open the URL above again and paste the new address.',
    };
  }
  return { code };
}

// ---------------------------------------------------------------------------
// Clipboard (OSC 52)
// ---------------------------------------------------------------------------

/**
 * The escape sequence that asks the terminal to put text on the clipboard. Inside
 * tmux it is wrapped for passthrough, which tmux forwards only when
 * allow-passthrough is on; copyToClipboard() asks tmux itself first.
 */
export function osc52Sequence(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const osc = `\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`;
  if (env.TMUX) return `\x1bPtmux;${osc.replace(/\x1b/g, '\x1b\x1b')}\x1b\\`;
  return osc;
}

/**
 * Sends text to the clipboard of the terminal the user is at. Returns how it was
 * sent; whether the terminal honours OSC 52 cannot be known from here.
 */
export function copyToClipboard(text: string, terminal: NodeJS.WritableStream): 'tmux' | 'osc52' {
  if (process.env.TMUX) {
    // tmux 3.2+: set a buffer and forward it to the outer terminal's clipboard.
    const result = spawnSync('tmux', ['load-buffer', '-w', '-'], { input: text });
    if (result.status === 0) return 'tmux';
  }
  terminal.write(osc52Sequence(text));
  return 'osc52';
}

// ---------------------------------------------------------------------------
// Interactive prompt
// ---------------------------------------------------------------------------

interface TtyInput extends NodeJS.ReadableStream {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?(mode: boolean): unknown;
}

export interface PromptOptions {
  authorizeUrl: string;
  redirectUri: string;
  state: string;
  input?: TtyInput;
  output?: NodeJS.WritableStream;
  copy?: (text: string) => string;
  signal?: AbortSignal;
}

/** Whether the user can be prompted: both ends of the `auth` command are a terminal. */
export function canPrompt(): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

// Escape sequences a terminal may send (arrow keys, bracketed-paste markers).
const ESCAPE_SEQUENCE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1bO.|\x1b/g;

/**
 * Shows the authorization URL and waits until the user pastes the callback
 * address, pressing c on an empty line to copy the URL. Resolves with the
 * authorization code. Rejects when Google reports an error in the pasted address
 * or the user presses Ctrl-C or Ctrl-D. Aborting the signal (the loopback
 * callback arrived first) restores the terminal and leaves the promise pending.
 */
export function promptForCallbackCode(options: PromptOptions): Promise<string> {
  const input = options.input ?? (process.stdin as TtyInput);
  const output = options.output ?? process.stderr;
  const copy = options.copy ?? ((text: string) => describeCopy(copyToClipboard(text, output)));

  output.write(
    '\nOpen this URL in a browser, on this machine or any other, to authorize:\n\n' +
      `  ${options.authorizeUrl}\n\n` +
      'Press c to copy it to the clipboard.\n' +
      `After you approve, the browser goes to ${options.redirectUri}/?... ` +
      '(on another device that page will not load). Copy that full address from the ' +
      'address bar, paste it here and press Enter.\n'
  );

  return new Promise<string>((resolve, reject) => {
    let line = '';
    const wasRaw = Boolean(input.isRaw);
    const prompt = () => output.write('> ');

    const finish = () => {
      input.removeListener('data', onData);
      options.signal?.removeEventListener('abort', onAbort);
      input.setRawMode?.(wasRaw);
      input.pause();
    };
    const onAbort = () => {
      output.write('\n');
      finish();
    };

    /** Returns true once the prompt is over. */
    const submit = (): boolean => {
      output.write('\n');
      const parsed = parseCallbackInput(line, options.state);
      line = '';
      if ('code' in parsed) {
        finish();
        resolve(parsed.code);
        return true;
      }
      if ('error' in parsed) {
        finish();
        reject(new Error(`Authorization error: ${parsed.error}`));
        return true;
      }
      output.write(`${parsed.invalid}\n`);
      prompt();
      return false;
    };

    const onData = (chunk: Buffer | string) => {
      const text = chunk.toString().replace(ESCAPE_SEQUENCE, '');
      for (const ch of text) {
        if (ch === '\x03' || (ch === '\x04' && !line)) {
          output.write('\n');
          finish();
          reject(new Error('Authorization cancelled.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          if (!line.trim()) {
            line = '';
            continue;
          }
          if (submit()) return;
          continue;
        }
        if (ch === '\x7f' || ch === '\b') {
          if (line) {
            line = line.slice(0, -1);
            output.write('\b \b');
          }
          continue;
        }
        if ((ch === 'c' || ch === 'C') && !line) {
          // Replace the empty prompt line with the result.
          output.write(`\r\x1b[2K${copy(options.authorizeUrl)}\n`);
          prompt();
          continue;
        }
        if (ch < ' ') continue;
        line += ch;
        output.write(ch);
      }
    };

    if (options.signal?.aborted) return;
    options.signal?.addEventListener('abort', onAbort, { once: true });
    input.setRawMode?.(true);
    input.on('data', onData);
    input.resume();
    prompt();
  });
}

function describeCopy(how: 'tmux' | 'osc52'): string {
  return how === 'tmux'
    ? 'Sent the URL to the clipboard through tmux.'
    : 'Sent the URL to the clipboard (OSC 52). If nothing arrived, your terminal does not ' +
        'allow programs to set the clipboard; copy the URL by hand.';
}
