// src/auth.ts
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { JWT } from 'google-auth-library';
import * as fs from 'fs/promises';
import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { fileURLToPath } from 'url';
import * as crypto from 'crypto';
import { logger } from './logger.js';
import { canPrompt, promptForCallbackCode } from './authPrompt.js';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRootDir = path.resolve(__dirname, '..');

/** Credentials file path (legacy dev workflow fallback). */
const CREDENTIALS_PATH = path.join(projectRootDir, 'credentials.json');

/**
 * Token storage directory following XDG Base Directory spec.
 * Uses $XDG_CONFIG_HOME if set, otherwise ~/.config.
 *
 * When GOOGLE_MCP_PROFILE is set, tokens are stored in a subdirectory
 * per profile, allowing multiple Google accounts (one per project).
 */
function getConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg || path.join(os.homedir(), '.config');
  const baseDir = path.join(base, 'google-docs-mcp');
  const profile = process.env.GOOGLE_MCP_PROFILE;
  if (profile && !/^[\w-]+$/.test(profile)) {
    throw new Error(
      'GOOGLE_MCP_PROFILE must contain only alphanumeric characters, hyphens, or underscores.'
    );
  }
  return profile ? path.join(baseDir, profile) : baseDir;
}

/**
 * The Google accounts the server works with. `main` is the user's own; `editor`
 * is the optional second one that makes the changes (editorAccount.ts).
 */
export type AccountName = 'main' | 'editor';

function getTokenPath(account: AccountName): string {
  return path.join(getConfigDir(), account === 'main' ? 'token.json' : 'editor-token.json');
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

const SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/script.external_request',
  'https://www.googleapis.com/auth/script.projects',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.events',
];

/** The editor account changes files and events; mail is always the user's own. */
const EDITOR_SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/script.projects',
  'https://www.googleapis.com/auth/calendar.events',
];

const TOKEN_CREDENTIAL_FIELDS = ['access_token', 'refresh_token', 'scope', 'token_type'] as const;

export function sanitizeStoredTokenCredentials(
  rawCredentials: unknown
): OAuth2Client['credentials'] {
  if (!rawCredentials || typeof rawCredentials !== 'object' || Array.isArray(rawCredentials)) {
    throw new Error('Invalid saved token format.');
  }

  const raw = rawCredentials as Record<string, unknown>;
  const credentials: Record<string, string | number> = {};

  for (const field of TOKEN_CREDENTIAL_FIELDS) {
    const value = raw[field];
    if (typeof value === 'string' && value.length > 0) {
      credentials[field] = value;
    }
  }

  if (typeof raw.expiry_date === 'number') {
    credentials.expiry_date = raw.expiry_date;
  }

  if (!credentials.refresh_token && !credentials.access_token) {
    throw new Error('Saved token does not contain OAuth token credentials.');
  }

  return credentials as OAuth2Client['credentials'];
}

export function createStoredTokenPayload(
  credentials: OAuth2Client['credentials']
): OAuth2Client['credentials'] {
  return sanitizeStoredTokenCredentials({
    refresh_token: credentials.refresh_token,
  });
}

// ---------------------------------------------------------------------------
// Client secrets resolution
// ---------------------------------------------------------------------------

/**
 * Resolves OAuth client ID and secret.
 *
 * Priority:
 *   1. GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET env vars (npx / production)
 *   2. credentials.json in the project root (local dev fallback)
 */
export function describeMissingCredentials(
  credentialsPath: string,
  envId?: string,
  envSecret?: string
): string {
  // A half-configured environment is the most confusing case: the user believes
  // they configured the server, so "no credentials found" reads as a bug.
  if (envId && !envSecret) {
    return (
      'GOOGLE_CLIENT_ID is set but GOOGLE_CLIENT_SECRET is not, so OAuth cannot start. ' +
      'Set GOOGLE_CLIENT_SECRET as well, or remove GOOGLE_CLIENT_ID and place a ' +
      `credentials.json file at ${credentialsPath} instead.`
    );
  }
  if (!envId && envSecret) {
    return (
      'GOOGLE_CLIENT_SECRET is set but GOOGLE_CLIENT_ID is not, so OAuth cannot start. ' +
      'Set GOOGLE_CLIENT_ID as well, or remove GOOGLE_CLIENT_SECRET and place a ' +
      `credentials.json file at ${credentialsPath} instead.`
    );
  }
  return (
    'No OAuth credentials found. Either set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, ' +
    `or download your OAuth client JSON from the Google Cloud Console and save it as ${credentialsPath}. ` +
    'Then run `npx @tianyulu/google-workspace-mcp auth` to authorize.'
  );
}

/** The example values the README and CONTRIBUTING.md show for the OAuth client. */
export const PLACEHOLDER_CLIENT_ID = 'your-client-id';
export const PLACEHOLDER_CLIENT_SECRET = 'your-client-secret';

/**
 * Returns an error message when GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET still
 * holds the example value copied from the docs, or null when neither does.
 *
 * Google answers such a client with a bare "invalid_client" page in the browser,
 * which does not say that the configuration was never filled in.
 */
export function describePlaceholderCredentials(envId?: string, envSecret?: string): string | null {
  const placeholders: string[] = [];
  if (envId?.trim() === PLACEHOLDER_CLIENT_ID) {
    placeholders.push(`GOOGLE_CLIENT_ID="${PLACEHOLDER_CLIENT_ID}"`);
  }
  if (envSecret?.trim() === PLACEHOLDER_CLIENT_SECRET) {
    placeholders.push(`GOOGLE_CLIENT_SECRET="${PLACEHOLDER_CLIENT_SECRET}"`);
  }
  if (placeholders.length === 0) return null;
  return (
    `${placeholders.join(' and ')} ${placeholders.length > 1 ? 'are' : 'is'} still the ` +
    `example value${placeholders.length > 1 ? 's' : ''} from the setup instructions. Replace ` +
    `${placeholders.length > 1 ? 'them' : 'it'} with the Client ID and Client Secret of your own ` +
    'OAuth client (Google Cloud Console -> APIs & Services -> Credentials), in the "env" block of ' +
    'your MCP client config or in your shell.'
  );
}

/**
 * Checks, before the server starts in stdio mode, that it has some way to
 * authorize with Google, and returns an error message when it has none (or when
 * the OAuth client is still the docs' placeholder), or null when it can start.
 *
 * Any one of these is enough: SERVICE_ACCOUNT_PATH, both GOOGLE_CLIENT_ID and
 * GOOGLE_CLIENT_SECRET, or a credentials.json file at credentialsPath. Whether
 * those credentials actually work is left to authorize().
 */
export function checkStartupCredentials(
  env: NodeJS.ProcessEnv = process.env,
  credentialsPath: string = CREDENTIALS_PATH,
  fileExists: (p: string) => boolean = existsSync
): string | null {
  const envId = env.GOOGLE_CLIENT_ID;
  const envSecret = env.GOOGLE_CLIENT_SECRET;

  const placeholder = describePlaceholderCredentials(envId, envSecret);
  if (placeholder) return placeholder;

  if (env.SERVICE_ACCOUNT_PATH) return null;
  if (envId && envSecret) return null;
  if (fileExists(credentialsPath)) return null;

  return describeMissingCredentials(credentialsPath, envId, envSecret);
}

async function loadClientSecrets(): Promise<{
  client_id: string;
  client_secret: string;
}> {
  // 1. Environment variables
  const envId = process.env.GOOGLE_CLIENT_ID;
  const envSecret = process.env.GOOGLE_CLIENT_SECRET;
  const placeholder = describePlaceholderCredentials(envId, envSecret);
  if (placeholder) {
    throw new Error(placeholder);
  }
  if (envId && envSecret) {
    return { client_id: envId, client_secret: envSecret };
  }

  // 2. credentials.json fallback
  let content: string;
  try {
    content = await fs.readFile(CREDENTIALS_PATH, 'utf8');
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      throw new Error(describeMissingCredentials(CREDENTIALS_PATH, envId, envSecret));
    }
    if (err.code === 'EACCES') {
      throw new Error(
        `credentials.json exists at ${CREDENTIALS_PATH} but is not readable (EACCES). ` +
          'Fix its permissions, or set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET instead.'
      );
    }
    throw err;
  }

  let keys: any;
  try {
    keys = JSON.parse(content);
  } catch {
    throw new Error(
      `${CREDENTIALS_PATH} is not valid JSON. Re-download the OAuth client JSON from the ` +
        'Google Cloud Console (APIs & Services -> Credentials -> your OAuth client -> Download JSON) ' +
        'and save it unmodified.'
    );
  }

  return extractClientSecrets(keys, CREDENTIALS_PATH);
}

/**
 * Validates the shape of a parsed credentials.json and returns the OAuth client
 * pair, or throws an error that says what is wrong with the file.
 *
 * Kept separate from the filesystem so every branch is testable, and because the
 * shape errors are what users actually hit: issue #57 reported the failure
 * surfacing as "Cannot destructure property 'client_secret' of
 * 'credentials.installed' as it is undefined", which names no file and suggests
 * no fix.
 */
export function extractClientSecrets(
  keys: any,
  credentialsPath: string
): { client_id: string; client_secret: string } {
  const key = keys?.installed || keys?.web;
  if (!key) {
    // Usually a service-account key or an API key rather than an OAuth client.
    const shape =
      Object.keys(keys ?? {})
        .slice(0, 5)
        .join(', ') || 'no top-level keys';
    throw new Error(
      `${credentialsPath} has no "installed" or "web" section, so it is not an OAuth client ` +
        `file (found: ${shape}). Download an OAuth 2.0 Client ID of type "Desktop app" or ` +
        '"Web application" from the Google Cloud Console; a service-account key will not work.'
    );
  }

  const missing = ['client_id', 'client_secret'].filter((field) => !key[field]);
  if (missing.length > 0) {
    throw new Error(
      `${credentialsPath} is missing ${missing.join(' and ')} inside its ` +
        `"${keys.installed ? 'installed' : 'web'}" section. Re-download the OAuth client JSON ` +
        'from the Google Cloud Console and save it unmodified.'
    );
  }

  return { client_id: key.client_id, client_secret: key.client_secret };
}

// ---------------------------------------------------------------------------
// Service account auth (unchanged)
// ---------------------------------------------------------------------------

async function authorizeWithServiceAccount(): Promise<JWT> {
  const serviceAccountPath = process.env.SERVICE_ACCOUNT_PATH!;
  const impersonateUser = process.env.GOOGLE_IMPERSONATE_USER;
  try {
    const keyFileContent = await fs.readFile(serviceAccountPath, 'utf8');
    const serviceAccountKey = JSON.parse(keyFileContent);

    const auth = new JWT({
      email: serviceAccountKey.client_email,
      key: serviceAccountKey.private_key,
      scopes: SCOPES,
      subject: impersonateUser,
    });
    await auth.authorize();
    if (impersonateUser) {
      logger.info(`Service Account authentication successful, impersonating: ${impersonateUser}`);
    } else {
      logger.info('Service Account authentication successful!');
    }
    return auth;
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      logger.error(`FATAL: Service account key file not found at path: ${serviceAccountPath}`);
      throw new Error(
        'Service account key file not found. Please check the path in SERVICE_ACCOUNT_PATH.'
      );
    }
    logger.error('FATAL: Error loading or authorizing the service account key:', error.message);
    throw new Error(
      'Failed to authorize using the service account. Ensure the key file is valid and the path is correct.'
    );
  }
}

// ---------------------------------------------------------------------------
// Token persistence (XDG path)
// ---------------------------------------------------------------------------

async function loadSavedCredentialsIfExist(account: AccountName): Promise<OAuth2Client | null> {
  try {
    const tokenPath = getTokenPath(account);
    const content = await fs.readFile(tokenPath, 'utf8');
    const credentials = sanitizeStoredTokenCredentials(JSON.parse(content));
    const { client_secret, client_id } = await loadClientSecrets();
    const client = new google.auth.OAuth2(client_id, client_secret);
    client.setCredentials(credentials);
    return client;
  } catch {
    return null;
  }
}

async function saveCredentials(
  client: OAuth2Client,
  account: AccountName,
  email: string | null
): Promise<void> {
  const configDir = getConfigDir();
  await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  const tokenPath = getTokenPath(account);
  const payload = JSON.stringify(
    { ...createStoredTokenPayload(client.credentials), ...(email ? { email } : {}) },
    null,
    2
  );
  await fs.writeFile(tokenPath, payload, { mode: 0o600 });
  logger.info('Token stored to', tokenPath);
}

// ---------------------------------------------------------------------------
// OAuth browser flow
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** The email address of the Google account a client is authorized as. */
export async function accountEmailOf(client: OAuth2Client): Promise<string> {
  const about = await google
    .drive({ version: 'v3', auth: client })
    .about.get({ fields: 'user(emailAddress)' });
  const email = about.data.user?.emailAddress?.toLowerCase();
  if (!email) throw new Error('Google did not report the address of the authorized account.');
  return email;
}

/**
 * The editor account as saved on this machine, or null when there is none and the
 * main account makes the changes itself. It is looked up each time it matters, so
 * that a running server follows an account added or removed anywhere else.
 */
export interface SavedEditor {
  /** Its address; null when the file cannot be used and the account has to authorize again. */
  email: string | null;
  /** Differs once another authorization was saved. */
  version: string;
}

export function savedEditor(): SavedEditor | null {
  let content: string;
  try {
    content = readFileSync(getTokenPath('editor'), 'utf8');
  } catch (error: any) {
    // A file that is there but cannot be read still means that there are two accounts:
    // changes must not go under the user's name without a word.
    return error.code === 'ENOENT' ? null : { email: null, version: '' };
  }
  return { email: savedEmail(content), version: content };
}

function savedEmail(tokenFile: string): string | null {
  try {
    const { email } = JSON.parse(tokenFile);
    return typeof email === 'string' && email ? email : null;
  } catch {
    return null;
  }
}

/** The address of the main account: as saved with its authorization, or from Google. */
export async function mainAccountEmail(): Promise<string> {
  const content = await fs.readFile(getTokenPath('main'), 'utf8').catch(() => '');
  const saved = savedEmail(content);
  if (saved) return saved;
  const client = await loadSavedCredentialsIfExist('main');
  if (!client) throw new Error('The main account has not been authorized yet.');
  return accountEmailOf(client);
}

/** Says which accounts the server works with, and what each does. */
export async function describeAccounts(): Promise<string> {
  const editor = savedEditor();
  const main = await mainAccountEmail().catch(() => 'the main account');
  return editor
    ? `Two accounts are set up: ${main} reads, ${editor.email ?? 'the editor account'} makes the changes.`
    : `One account is set up: ${main} reads and makes the changes.`;
}

/**
 * Removes the editor account from this machine. Returns whether there was one. Its
 * grant is not revoked at Google: that would sign it out on other machines too.
 */
export async function removeEditor(): Promise<boolean> {
  try {
    await fs.unlink(getTokenPath('editor'));
    return true;
  } catch (error: any) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Thrown by authorize() when the server has an OAuth client but no saved
 * authorization for it. The stdio server answers the tool call that met it with
 * the authorization URL (localAuth.ts).
 */
export class AuthorizationRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationRequiredError';
  }
}

/** One authorization attempt: a consent URL and the loopback address Google sends the code to. */
export interface PendingAuthorization {
  authorizeUrl: string;
  redirectUri: string;
  /** Ties a callback to this attempt; a pasted callback address must carry it. */
  state: string;
  expiresAt: number;
  /**
   * Settles once the attempt is over: with the authorized client after a code
   * arrived (on the loopback server or through submitCode) and was exchanged and
   * saved, or with the reason it failed.
   */
  done: Promise<OAuth2Client>;
  /** Hands in the code from a callback address the user pasted. */
  submitCode(code: string): void;
  /** Ends the attempt without a code. */
  cancel(reason: Error): void;
}

/**
 * Starts an authorization attempt: opens the loopback callback server and builds
 * the consent URL. The code may arrive on the loopback server (a browser on this
 * machine) or through submitCode (a browser elsewhere, whose callback address the
 * user pastes back). The attempt ends by itself after timeoutMs.
 */
export async function beginAuthorization(
  timeoutMs: number,
  account: AccountName = 'main'
): Promise<PendingAuthorization> {
  const { client_secret, client_id } = await loadClientSecrets();
  // The account this authorization must not come from.
  let otherEmail: string | null = null;
  if (account === 'main') {
    otherEmail = savedEditor()?.email ?? null;
  } else {
    otherEmail = await mainAccountEmail().catch((error: any) => {
      throw new Error(
        'The main account has to be authorized before the editor account, so that the two can ' +
          `be told apart: ${error?.message || error}`
      );
    });
  }

  // Start a temporary local server to receive the OAuth callback
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const port = (server.address() as { port: number }).port;
  const redirectUri = `http://localhost:${port}`;

  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirectUri);

  const state = crypto.randomBytes(32).toString('hex');

  // prompt: 'consent' is what makes re-authorization actually work. Google returns a refresh
  // token only when it re-asks for consent; for an app the user already granted, an offline
  // request without it yields an access token and no refresh token. Since only the refresh
  // token is persisted, a re-auth would then save nothing and leave the old grant — and its
  // old, narrower scope set — in place, while still reporting success. Adding a scope to
  // SCOPES would appear to do nothing at all.
  const authorizeUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    // With two accounts, always let the user choose which one approves.
    prompt: otherEmail ? 'select_account consent' : 'consent',
    scope: (account === 'editor' ? EDITOR_SCOPES : SCOPES).join(' '),
    state,
  });

  let submitCode!: (code: string) => void;
  let cancel!: (reason: Error) => void;
  const codeArrived = new Promise<string>((resolve, reject) => {
    submitCode = resolve;
    cancel = reject;
  });

  const timeout = setTimeout(
    () =>
      cancel(
        new Error(
          `No authorization arrived within ${Math.round(timeoutMs / 60_000)} minutes. ` +
            'Start the authorization again.'
        )
      ),
    timeoutMs
  );

  // The browser is answered once the outcome is known: the account may be the wrong one.
  const waitingPages: http.ServerResponse[] = [];
  const answerPages = (title: string, text: string) =>
    Promise.all(
      waitingPages.splice(0).map(
        (res) =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 1000).unref();
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
            res.end(`<h1>${title}</h1><p>${escapeHtml(text)}</p>`, () => resolve());
          })
      )
    );

  server.on('request', (req, res) => {
    const url = new URL(req.url!, `http://localhost:${port}`);
    const authCode = url.searchParams.get('code');
    const error = url.searchParams.get('error');

    if (error) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>Authorization failed</h1><p>You can close this tab.</p>');
      cancel(new Error(`Authorization error: ${error}`));
      return;
    }

    const returnedState = url.searchParams.get('state');
    if (returnedState !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end('<h1>Invalid state parameter</h1><p>Possible CSRF attack. Please try again.</p>');
      return;
    }

    if (authCode) {
      waitingPages.push(res);
      submitCode(authCode);
    }
  });

  const exchange = async () => {
    let code: string;
    try {
      code = await codeArrived;
    } finally {
      clearTimeout(timeout);
      server.close();
    }

    const { tokens } = await oAuth2Client.getToken(code);
    oAuth2Client.setCredentials(tokens);
    if (!tokens.refresh_token) {
      // Nothing is persisted without a refresh token, so this run changed nothing on disk. Said
      // as a warning it reads as a minor caveat under a success message, and the stale grant
      // goes unnoticed until some tool fails for a reason that looks unrelated.
      throw new Error(
        'Google returned no refresh token, so nothing was saved and the previous authorization ' +
          '(with whatever scopes it had) is still in force. Revoke this app at ' +
          'https://myaccount.google.com/permissions and run the auth flow again.'
      );
    }
    const email = await accountEmailOf(oAuth2Client).catch((error) => {
      // With one account the address is only for display.
      if (otherEmail) throw error;
      return null;
    });
    if (otherEmail && email === otherEmail) {
      throw new Error(
        `${email} is already the ${account === 'editor' ? 'main' : 'editor'} account, so nothing ` +
          'was saved. Start again and choose the other account in the browser.'
      );
    }
    await saveCredentials(oAuth2Client, account, email);
    logger.info(`Authentication successful! Granted scopes: ${tokens.scope ?? '(not reported)'}`);
    return oAuth2Client;
  };

  const done = (async () => {
    try {
      const client = await exchange();
      if (waitingPages.length > 0) {
        await answerPages(
          'Authorization successful!',
          `${await describeAccounts()} You can close this tab.`
        );
      }
      return client;
    } catch (error: any) {
      await answerPages('Authorization failed', error?.message || String(error));
      throw error;
    }
  })();
  // Whoever started the attempt may look at `done` only later.
  done.catch(() => {});

  return {
    authorizeUrl,
    redirectUri,
    state,
    expiresAt: Date.now() + timeoutMs,
    done,
    submitCode,
    cancel,
  };
}

/**
 * Runs the OAuth flow for the `auth` subcommand: prints the authorization URL and
 * waits for the code on the loopback callback server. With `interactive`, the user
 * may instead paste the address the browser ended on (for a browser on another
 * device; see authPrompt.ts) and copy the URL with c.
 */
async function authenticate(interactive: boolean, account: AccountName): Promise<OAuth2Client> {
  const pending = await beginAuthorization(5 * 60 * 1000, account);
  const stopPrompt = new AbortController();
  if (interactive) {
    promptForCallbackCode({
      authorizeUrl: pending.authorizeUrl,
      redirectUri: pending.redirectUri,
      state: pending.state,
      signal: stopPrompt.signal,
    }).then(pending.submitCode, pending.cancel);
  } else {
    logger.info('Authorize this app by visiting this url:', pending.authorizeUrl);
  }

  try {
    return await pending.done;
  } finally {
    stopPrompt.abort();
  }
}

/**
 * When the saved authorization was last written (ms since the epoch), or null
 * when there is none. Lets the server notice an authorization made outside it
 * (the `auth` subcommand in a terminal, a login command).
 */
export async function savedTokenModifiedAt(account: AccountName = 'main'): Promise<number | null> {
  try {
    return (await fs.stat(getTokenPath(account))).mtimeMs;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Main authorization entry point used by the server.
 *
 * Resolution order:
 *   1. SERVICE_ACCOUNT_PATH env var -> service account JWT
 *   2. Saved token in ~/.config/google-docs-mcp/token.json -> OAuth2Client
 *
 * Without either it throws AuthorizationRequiredError: the server has no
 * terminal to run the browser flow in, so the flow is offered through the tool
 * call that needed Google (localAuth.ts) or run with the `auth` subcommand.
 */
export async function authorize(): Promise<OAuth2Client | JWT> {
  if (process.env.SERVICE_ACCOUNT_PATH) {
    logger.info('Service account path detected. Attempting service account authentication...');
    return authorizeWithServiceAccount();
  }

  logger.info('Attempting OAuth 2.0 authentication...');
  const client = await loadSavedCredentialsIfExist('main');
  if (client) {
    logger.info('Using saved credentials.');
    return client;
  }
  // Fails here, with its own message, when the OAuth client itself is unusable.
  await loadClientSecrets();
  throw new AuthorizationRequiredError('this server has no saved Google authorization');
}

/** The client of the editor account, from its saved authorization. */
export async function authorizeEditor(): Promise<OAuth2Client> {
  const client = savedEditor()?.email ? await loadSavedCredentialsIfExist('editor') : null;
  if (client) return client;
  await loadClientSecrets();
  throw new AuthorizationRequiredError('the saved authorization of the editor account is unusable');
}

/**
 * Forces the interactive OAuth browser flow, ignoring any saved token.
 * Used by the `auth` CLI subcommand to let users (re-)authorize.
 */
export async function runAuthFlow(account: AccountName = 'main'): Promise<void> {
  await authenticate(canPrompt(), account);
}
