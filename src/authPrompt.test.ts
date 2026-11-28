import { describe, it, expect } from 'vitest';
import { PassThrough } from 'node:stream';
import { osc52Sequence, parseCallbackInput, promptForCallbackCode } from './authPrompt.js';

const STATE = 'abc123';
const CALLBACK = `http://localhost:41234/?state=${STATE}&code=4/0AQSTgQ-code&scope=email`;

describe('pasted callback address', () => {
  it('takes the code from the full address', () => {
    expect(parseCallbackInput(CALLBACK, STATE)).toEqual({ code: '4/0AQSTgQ-code' });
  });

  it('accepts an address shown without its scheme, with surrounding spaces', () => {
    const bare = `  localhost:41234/?state=${STATE}&code=xyz \n`;
    expect(parseCallbackInput(bare, STATE)).toEqual({ code: 'xyz' });
  });

  it('reports the error Google sent back', () => {
    const denied = `http://localhost:41234/?error=access_denied&state=${STATE}`;
    expect(parseCallbackInput(denied, STATE)).toEqual({ error: 'access_denied' });
  });

  it('refuses an address from another attempt', () => {
    const other = 'http://localhost:41234/?state=other&code=xyz';
    expect(parseCallbackInput(other, STATE)).toHaveProperty('invalid');
  });

  it('refuses the authorization URL itself and text that is no address', () => {
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc123';
    expect(parseCallbackInput(authUrl, STATE)).toHaveProperty('invalid');
    expect(parseCallbackInput('not an address', STATE)).toHaveProperty('invalid');
    expect(parseCallbackInput('   ', STATE)).toHaveProperty('invalid');
  });
});

describe('OSC 52 sequence', () => {
  const payload = Buffer.from('https://example.com/?a=1').toString('base64');

  it('carries the text base64-encoded', () => {
    expect(osc52Sequence('https://example.com/?a=1', {})).toBe(`\x1b]52;c;${payload}\x07`);
  });

  it('is wrapped for tmux passthrough inside tmux', () => {
    const wrapped = osc52Sequence('https://example.com/?a=1', { TMUX: '/tmp/tmux-1000/default' });
    expect(wrapped).toBe(`\x1bPtmux;\x1b\x1b]52;c;${payload}\x07\x1b\\`);
  });
});

function fakeTerminal() {
  const input = new PassThrough() as PassThrough & {
    isTTY: boolean;
    isRaw: boolean;
    setRawMode(mode: boolean): void;
  };
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode: boolean) => {
    input.isRaw = mode;
  };
  const output = new PassThrough();
  let shown = '';
  output.on('data', (chunk) => (shown += chunk.toString()));
  return { input, output, shown: () => shown };
}

describe('authorization prompt', () => {
  const base = {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc123',
    redirectUri: 'http://localhost:41234',
    state: STATE,
  };

  it('copies the URL on c and resolves with the code of the pasted address', async () => {
    const term = fakeTerminal();
    const copied: string[] = [];
    const code = promptForCallbackCode({
      ...base,
      input: term.input,
      output: term.output,
      copy: (text) => {
        copied.push(text);
        return 'copied';
      },
    });

    expect(term.input.isRaw).toBe(true);
    term.input.write('c');
    // A paste arrives in one chunk, possibly inside bracketed-paste markers.
    term.input.write(`\x1b[200~${CALLBACK}\x1b[201~\r`);

    await expect(code).resolves.toBe('4/0AQSTgQ-code');
    expect(copied).toEqual([base.authorizeUrl]);
    expect(term.shown()).toContain(base.authorizeUrl);
    expect(term.shown()).toContain('copied');
    expect(term.input.isRaw).toBe(false);
  });

  it('treats c inside a pasted address as text, and backspace as an edit', async () => {
    const term = fakeTerminal();
    let copies = 0;
    const code = promptForCallbackCode({
      ...base,
      input: term.input,
      output: term.output,
      copy: () => {
        copies++;
        return '';
      },
    });

    term.input.write(`${CALLBACK}cX\x7f\x7f\r`);
    await expect(code).resolves.toBe('4/0AQSTgQ-code');
    expect(copies).toBe(0);
  });

  it('asks again after a wrong paste', async () => {
    const term = fakeTerminal();
    const code = promptForCallbackCode({ ...base, input: term.input, output: term.output });

    term.input.write('http://localhost:41234/?state=other&code=xyz\r');
    term.input.write(`${CALLBACK}\r`);
    await expect(code).resolves.toBe('4/0AQSTgQ-code');
    expect(term.shown()).toContain('another authorization attempt');
  });

  it('rejects on Ctrl-C and on an error from Google', async () => {
    const cancelled = fakeTerminal();
    const first = promptForCallbackCode({
      ...base,
      input: cancelled.input,
      output: cancelled.output,
    });
    cancelled.input.write('\x03');
    await expect(first).rejects.toThrow('cancelled');
    expect(cancelled.input.isRaw).toBe(false);

    const denied = fakeTerminal();
    const second = promptForCallbackCode({ ...base, input: denied.input, output: denied.output });
    denied.input.write(`http://localhost:41234/?error=access_denied&state=${STATE}\r`);
    await expect(second).rejects.toThrow('access_denied');
  });

  it('restores the terminal when the loopback callback wins', () => {
    const term = fakeTerminal();
    const stop = new AbortController();
    void promptForCallbackCode({
      ...base,
      input: term.input,
      output: term.output,
      signal: stop.signal,
    });

    expect(term.input.isRaw).toBe(true);
    stop.abort();
    expect(term.input.isRaw).toBe(false);
    expect(term.input.listenerCount('data')).toBe(0);
  });
});
