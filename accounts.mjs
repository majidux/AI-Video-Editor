import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const permission = 'chatgpt.tokens.use.direct';
const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max'];
const reasoningModels = new Set([
  'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra',
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-luna'
]);
const modelEfforts = model => reasoningModels.has(model.replace(/-\d{4}-\d{2}-\d{2}$/, '')) ? effortLevels : [];
const openaiScopes = `openid profile email offline_access resource.invoke ${permission}`;
const youtubeScope = 'https://www.googleapis.com/auth/youtube.upload';
const googleToken = 'https://oauth2.googleapis.com/token';
const openaiToken = issuer + '/api/accounts/oauth/token';
const random = () => randomBytes(32).toString('base64url');

export function powershell(script, input = '') {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true });
    let result = '';
    ps.stdout.setEncoding('utf8');
    ps.stdout.on('data', chunk => { result += chunk; });
    ps.stderr.resume();
    ps.on('error', reject);
    ps.stdin.on('error', () => {});
    ps.stdin.end(input);
    ps.on('close', code => code === 0 ? resolve(result.trim()) : reject(new Error('Windows could not complete the requested operation.')));
  });
}

export function openBrowser(url) {
  return powershell('Start-Process ([Console]::In.ReadToEnd())', url);
}

const vaultKey = Buffer.from(process.env.EDITOR_VAULT_KEY || '', 'hex');
delete process.env.EDITOR_VAULT_KEY;
function protect(value, decrypt = false) {
  if (process.platform === 'darwin') {
    if (vaultKey.length !== 32) throw new Error('The macOS Keychain is unavailable.');
    const bytes = Buffer.from(value, 'base64');
    if (decrypt) {
      const cipher = createDecipheriv('aes-256-gcm', vaultKey, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('base64');
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', vaultKey, nonce);
    const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
  }
  const action = decrypt ? 'Unprotect' : 'Protect';
  return powershell(`
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $result = [Security.Cryptography.ProtectedData]::${action}($bytes, $null, 'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($result))
  `, value);
}

async function json(response, provider) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof body.error === 'object' ? body.error?.message : body.error_description || body.error;
    const error = new Error(`${provider} (${response.status})${detail ? ': ' + detail : ''}`);
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

const form = (endpoint, data) => fetch(endpoint, { method: 'POST', body: new URLSearchParams(data), signal: AbortSignal.timeout(30000) });
const catalog = token => fetch(resource + '/models', {
  headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000)
})
  .then(response => json(response, 'ChatGPT'));

async function validateIdentity(idToken, client, nonce) {
  const parts = (idToken || '').split('.');
  if (parts.length !== 3) throw new Error('ChatGPT did not return a valid identity token.');
  const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url')));
  const discovery = await fetch(issuer + '/.well-known/openid-configuration', { signal: AbortSignal.timeout(20000) })
    .then(res => json(res, 'ChatGPT'));
  const keysURL = new URL(discovery.jwks_uri);
  if (keysURL.origin !== issuer) throw new Error('Unexpected OpenAI signing key endpoint.');
  const { keys } = await fetch(keysURL, { signal: AbortSignal.timeout(20000) }).then(res => json(res, 'ChatGPT'));
  const key = keys.find(k => k.kid === header.kid && k.kty === 'RSA');
  if (header.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error('ChatGPT identity signature could not be verified.');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer || !audiences.includes(client) || (audiences.length > 1 && claims.azp !== client) ||
      !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000 || claims.nonce !== nonce ||
      typeof claims.sub !== 'string' || !claims.sub) {
    throw new Error('ChatGPT returned an invalid sign-in identity.');
  }
  return claims;
}

export class Accounts {
  constructor(folder) {
    this.folder = folder;
    this.pending = {};
    this.errors = {};
    this.renewals = new WeakMap();
    this.data = { host: `urn:uuid:${randomUUID()}`, openai: [] };
  }

  async load() {
    await mkdir(this.folder, { recursive: true });
    try {
      const encrypted = await readFile(join(this.folder, 'accounts.dpapi'), 'utf8');
      this.data = JSON.parse(Buffer.from(await protect(encrypted, true), 'base64'));
      const { host, openai, active, chatHistory, editorSettings, googleClient, youtube } = this.data;
      this.data = { host, openai, active, chatHistory, editorSettings, googleClient, youtube };
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(this.data.host)) {
        this.data.host = `urn:uuid:${this.data.host}`;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async save() {
    const file = join(this.folder, 'accounts.dpapi');
    const temporary = file + '.' + randomUUID() + '.tmp';
    const value = Buffer.from(JSON.stringify(this.data)).toString('base64');
    this.saving = (this.saving || Promise.resolve()).catch(() => {}).then(async () => {
      try {
        await writeFile(temporary, await protect(value), { flag: 'wx' });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
    });
    return this.saving;
  }

  active() {
    return this.data.openai.find(account => account.client === this.data.active);
  }

  chatHistory() {
    const client = this.active()?.client;
    return this.status().connected && client ? this.data.chatHistory?.[client] || [] : [];
  }

  async recordChat(client, question, answer) {
    if (!client) return;
    const records = this.data.chatHistory ||= {};
    const history = [...(records[client] || []), { question, answer }].slice(-100);
    let remaining = 120000;
    for (let i = history.length - 1; i >= 0; i--) {
      remaining -= history[i].question.length + history[i].answer.length;
      if (remaining < 0 && i < history.length - 1) {
        history.splice(0, i + 1);
        break;
      }
    }
    records[client] = history;
    await this.save();
  }

  async begin(provider, origin, selected, launch = openBrowser) {
    const openai = provider === 'openai';
    const registration = openai
      ? this.data.openai.find(account => account.client === selected)
      : this.data.googleClient;
    if (!openai && !registration) {
      await launch('https://console.cloud.google.com/apis/credentials');
      return { setup: true };
    }
    const state = random(), verifier = random(), nonce = random();
    const redirect = origin + (openai ? '/auth/callback' : '/youtube/callback');
    const client = registration?.client || 'dynamic_agent_client';
    const url = new URL(openai ? issuer + '/api/accounts/authorize' : 'https://accounts.google.com/o/oauth2/v2/auth');
    const params = {
      client_id: client, redirect_uri: redirect, response_type: 'code', state,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      scope: openai ? openaiScopes : youtubeScope
    };
    if (openai) {
      Object.assign(params, { nonce, resource, ext_agent_host_id: this.data.host });
      if (!registration) params.agent_name_hint = 'AI Video Editor';
      if (registration?.id_token) params.id_token_hint = registration.id_token;
      if (registration?.email) params.login_hint = registration.email;
      await this.save();
    } else {
      Object.assign(params, { access_type: 'offline', prompt: 'select_account consent' });
    }
    url.search = new URLSearchParams(params);
    delete this.errors[provider];
    this.pending[provider] = { state, verifier, nonce, redirect, registration, expires: Date.now() + 10 * 60000 };
    try { await launch(url.href); }
    catch (error) { delete this.pending[provider]; throw error; }
  }

  async callback(provider, query) {
    const attempt = this.pending[provider];
    if (!attempt || attempt.expires < Date.now() || attempt.state !== query.get('state')) {
      throw new Error('This sign-in attempt expired or could not be verified.');
    }
    delete this.pending[provider];
    try {
      const code = query.get('code');
      if (query.has('error') || !code) throw new Error('Sign-in was declined or interrupted.');
      const openai = provider === 'openai';
      const issued = query.get('client_id');
      const { registration, redirect, verifier, nonce } = attempt;
      const client = registration?.client || issued;
      if (!client || (openai && !/^oaiapp_[A-Za-z0-9_-]+$/.test(client)) ||
        (openai && issued && issued !== client)) throw new Error('Missing or inconsistent ChatGPT registration.');
      const params = { grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: redirect };
      if (openai) params.resource = resource;
      else if (registration.secret) params.client_secret = registration.secret;
      const result = await json(await form(openai ? openaiToken : googleToken, params), openai ? 'ChatGPT' : 'Google');
      if (!result.access_token) throw new Error('Sign-in did not return an access token.');
      const account = { ...result, client, expires: Date.now() + Number(result.expires_in || 3600) * 1000 };
      if (openai) {
        const identity = await validateIdentity(result.id_token, client, nonce);
        if (registration && registration.sub !== identity.sub) throw new Error('ChatGPT returned a different account.');
        account.sub = identity.sub;
        account.email = identity.email || identity.sub;
        this.data.openai = this.data.openai.filter(saved => saved.client !== client).concat(account);
        this.data.active = client;
        if (!result.scope?.split(' ').includes(permission)) this.errors.openai = 'Enable ChatGPT plan access to use the editor chat.';
      } else {
        if (!result.scope?.split(' ').includes(youtubeScope)) throw new Error('Grant YouTube upload access to continue.');
        this.data.youtube = account;
      }
      await this.save();
    } catch (error) {
      this.errors[provider] = error.message;
      throw error;
    }
  }

  async configureGoogle(config) {
    const client = config?.installed?.client_id;
    if (typeof client !== 'string' || !client.endsWith('.apps.googleusercontent.com')) {
      throw new Error('Choose the JSON for a Google OAuth Desktop app client.');
    }
    this.data.googleClient = { client, secret: config.installed.client_secret };
    delete this.data.youtube;
    await this.save();
  }

  async signout(provider) {
    const openai = provider === 'openai';
    const account = openai ? this.active() : this.data.youtube;
    if (account) {
      await this.renewals.get(account)?.catch(() => {});
      try {
        if (openai && account.refresh_token) {
          const discovery = await fetch(issuer + '/.well-known/openid-configuration', { signal: AbortSignal.timeout(5000) })
            .then(res => json(res, 'ChatGPT'));
          if (new URL(discovery.revocation_endpoint).origin === issuer) {
            await form(discovery.revocation_endpoint, { token: account.refresh_token, token_type_hint: 'refresh_token', client_id: account.client });
          }
        } else if (!openai && (account.refresh_token || account.access_token)) {
          await form('https://oauth2.googleapis.com/revoke', { token: account.refresh_token || account.access_token });
        }
      } catch {
        // A provider can be unreachable. Always clear the local session.
      }
      if (openai) {
        this.data.openai = this.data.openai.map(saved => saved.client === account.client
          ? { client: saved.client, sub: saved.sub, email: saved.email } : saved);
        delete this.data.active;
      } else delete this.data.youtube;
    }
    delete this.pending[provider];
    delete this.errors[provider];
    await this.save();
  }

  status() {
    const account = this.active();
    const connected = !!(account?.access_token && account.scope?.split(' ').includes(permission));
    const pending = name => this.pending[name]?.expires > Date.now();
    return {
      connected, activeAccount: account?.client, email: account?.email, youtube: !!this.data.youtube?.access_token,
      googleConfigured: !!this.data.googleClient, errors: this.errors,
      openaiPending: pending('openai'), youtubePending: pending('youtube'),
      accounts: this.data.openai.map(({ client, email }) => ({ client, email }))
    };
  }

  async token(provider = 'openai') {
    const openai = provider === 'openai';
    const account = openai ? this.active() : this.data.youtube;
    if (!(openai ? this.status().connected : this.status().youtube)) throw new Error(`Sign in to ${openai ? 'ChatGPT' : 'YouTube'} first.`);
    if (account.expires > Date.now() + 60000) return account.access_token;
    let renewal = this.renewals.get(account);
    if (!renewal) {
      renewal = this.renewToken(provider, account).finally(() => this.renewals.delete(account));
      this.renewals.set(account, renewal);
    }
    return renewal;
  }

  async renewToken(provider, account) {
    const openai = provider === 'openai';
    const params = { grant_type: 'refresh_token', client_id: account.client, refresh_token: account.refresh_token };
    if (openai) params.resource = resource;
    else if (this.data.googleClient.secret) params.client_secret = this.data.googleClient.secret;
    const refreshed = await json(await form(openai ? openaiToken : googleToken, params), 'Could not renew sign-in');
    Object.assign(account, refreshed, { expires: Date.now() + Number(refreshed.expires_in || 3600) * 1000 });
    await this.save();
    if (openai && !this.status().connected) throw new Error('ChatGPT plan permission has expired. Sign in again.');
    return account.access_token;
  }

  async models() {
    if (!this.status().connected) return [];
    const result = await catalog(await this.token());
    return (result.models || []).filter(model => model.visibility === 'list' && typeof model.slug === 'string')
      .map(({ slug, display_name }) => ({ slug, name: display_name, efforts: modelEfforts(slug) }));
  }
}

export async function chatText(token, model, instructions, messages, effort) {
  const request = { model, store: false, stream: true, instructions, input: messages };
  if (effort) {
    if (!modelEfforts(model).includes(effort)) throw new Error('Choose an effort supported by the selected model.');
    request.reasoning = { effort };
  }
  const response = await fetch(resource + '/responses', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(240000),
    body: JSON.stringify(request)
  });
  if (!response.ok) await json(response, 'ChatGPT');
  let buffer = '', output = '', completed = false;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r/g, '');
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const data = buffer.slice(0, boundary).split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n').trim();
      buffer = buffer.slice(boundary + 2);
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      if (event.type === 'response.output_text.delta') output += event.delta;
      if (event.type === 'response.completed') {
        completed = true;
        const finalText = (event.response?.output || [])
          .flatMap(item => item.content || [])
          .map(part => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '')
          .join('\n').trim();
        if (finalText) output = finalText;
      }
      if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
        const error = new Error(event.message || event.response?.error?.message || 'ChatGPT did not complete the response.');
        error.code = event.code || event.response?.error?.code;
        throw error;
      }
    }
  }
  if (!completed || !output.trim()) throw new Error('ChatGPT returned no completed response.');
  return output.trim();
}

export async function chat(token, model, instructions, messages, effort) {
  const output = await chatText(token, model, instructions, messages, effort);
  try { return JSON.parse(output.replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw new Error('ChatGPT returned an unreadable edit response. Try the request again.'); }
}
