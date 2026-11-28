import crypto from 'crypto';
import type { Response } from 'express';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidGrantError, InvalidTokenError, InvalidTargetError, InvalidClientMetadataError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { OAuthClient, OAuthRequest, OAuthCode, OAuthGrant, type IOAuthRequest, type IOAuthCode } from '../models/OAuth';
import User from '../models/User';
import { status } from '../misc/consts-user-model';
import { appClientUrl } from '../config';
import { looksLikeAgentToken, resolveAgentToken } from '../helpers/agentToken';
import type { IUser } from '../types';
import type { Types } from 'mongoose';

// Servidor de autorización OAuth 2.1 (con PKCE y registro dinámico) para el endpoint /mcp.
// Lo usan los conectores que no admiten tokens pegados a mano (claude.ai web y móvil).
// El consentimiento lo da el usuario en el Client (/oauth/consent) con su sesión normal.

export const ACCESS_TOKEN_SECONDS = 60 * 60;          // 1 hora
export const REFRESH_TOKEN_DAYS   = 60;               // deslizante: se extiende en cada refresh
const CODE_SECONDS    = 5 * 60;
const REQUEST_SECONDS = 10 * 60;
const LAST_USED_THROTTLE_MS = 5 * 60_000;
export const SCOPE = 'shadowclan';

const ACCESS_PREFIX  = 'sc_oat_';
const REFRESH_PREFIX = 'sc_ort_';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/** Compara identificadores de recurso (RFC 8707) ignorando fragmento y una barra final. */
export function sameResource(a: string | URL, b: string | URL): boolean {
  const norm = (u: string | URL) => { const x = new URL(String(u)); x.hash = ''; return x.href.replace(/\/$/, ''); };
  try { return norm(a) === norm(b); } catch { return false; }
}

/** Solo https, o http en loopback (clientes de escritorio / CLI como Claude Code). */
export function isAllowedRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

const clientName = (c: { client_name?: string } | Record<string, unknown>) =>
  String((c as { client_name?: string }).client_name || 'Agente de IA').slice(0, 80);

/**
 * Consume un documento de un solo uso: solo gana quien logra borrarlo (si dos requests
 * llegan a la vez, el segundo ve deletedCount = 0 y se rechaza).
 */
async function consumeOnce<T extends { _id: unknown }>(
  model: { findOne(f: object): { lean(): Promise<unknown> }; deleteOne(f: object): Promise<{ deletedCount?: number }> },
  filter: object,
): Promise<T | null> {
  const doc = (await model.findOne(filter).lean()) as T | null;
  if (!doc) return null;
  const { deletedCount } = await model.deleteOne({ _id: doc._id });
  return deletedCount === 1 ? doc : null;
}

async function activeUser(id: Types.ObjectId | string): Promise<IUser | null> {
  const user = await User.findById(id);
  return user && user.status === status.active ? user : null;
}

// ── Clientes ────────────────────────────────────────────────────────────────

const clientsStore: OAuthRegisteredClientsStore = {
  async getClient(clientId) {
    const doc = await OAuthClient.findOne({ clientId }).lean();
    return (doc?.info as OAuthClientInformationFull | undefined) ?? undefined;
  },
  async registerClient(client) {
    const uris = client.redirect_uris ?? [];
    if (!uris.length || !uris.every(u => isAllowedRedirectUri(String(u)))) {
      throw new InvalidClientMetadataError('redirect_uris debe usar https (o http solo en localhost).');
    }
    const full = client as OAuthClientInformationFull;
    await OAuthClient.create({ clientId: full.client_id, info: JSON.parse(JSON.stringify(full)) });
    return full;
  },
};

// ── Consentimiento (lo usa controllers/oauth-authorization) ─────────────────

export async function getPendingRequest(requestId: string) {
  const req = await OAuthRequest.findOne({ requestHash: sha256(requestId), expiresAt: { $gt: new Date() } }).lean();
  if (!req) return null;
  const client = await clientsStore.getClient(req.clientId);
  if (!client) return null;
  return { req, client };
}

function redirectWith(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.href;
}

/** El usuario aprueba: emite un código de un solo uso y devuelve la URL de retorno del cliente. */
export async function approveRequest(requestId: string, user: IUser): Promise<string | null> {
  const req = await consumeOnce<IOAuthRequest & { _id: unknown }>(OAuthRequest, { requestHash: sha256(requestId), expiresAt: { $gt: new Date() } });
  if (!req) return null;
  const code = random();
  await OAuthCode.create({
    codeHash: sha256(code),
    clientId: req.clientId,
    user: user._id,
    redirectUri: req.redirectUri,
    codeChallenge: req.codeChallenge,
    scopes: req.scopes,
    resource: req.resource,
    expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
  });
  return redirectWith(req.redirectUri, { code, state: req.state });
}

/** El usuario rechaza: devuelve la URL de retorno con `access_denied`. */
export async function denyRequest(requestId: string): Promise<string | null> {
  const req = await consumeOnce<IOAuthRequest & { _id: unknown }>(OAuthRequest, { requestHash: sha256(requestId) });
  if (!req) return null;
  return redirectWith(req.redirectUri, {
    error: 'access_denied', error_description: 'El usuario rechazó la autorización.', state: req.state,
  });
}

// ── Provider ────────────────────────────────────────────────────────────────

function issueTokens() {
  const access = ACCESS_PREFIX + random(32);
  const refresh = REFRESH_PREFIX + random(48);
  const now = Date.now();
  return {
    access, refresh,
    fields: {
      accessHash: sha256(access),
      accessExpiresAt: new Date(now + ACCESS_TOKEN_SECONDS * 1000),
      refreshHash: sha256(refresh),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_DAYS * 86_400_000),
    },
  };
}

const tokenResponse = (access: string, refresh: string, scopes: string[]): OAuthTokens => ({
  access_token: access,
  token_type: 'Bearer',
  expires_in: ACCESS_TOKEN_SECONDS,
  refresh_token: refresh,
  scope: scopes.join(' '),
});

export function createProvider(mcpUrl: string): OAuthServerProvider {
  const checkResource = (resource?: URL | string) => {
    if (resource && !sameResource(resource, mcpUrl)) throw new InvalidTargetError('resource no corresponde a este servidor MCP.');
  };

  return {
    clientsStore,

    async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
      checkResource(params.resource);
      const requestId = random();
      await OAuthRequest.create({
        requestHash: sha256(requestId),
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state,
        scopes: [SCOPE],
        resource: params.resource?.href,
        expiresAt: new Date(Date.now() + REQUEST_SECONDS * 1000),
      });
      res.redirect(302, `${appClientUrl}/oauth/consent?request=${encodeURIComponent(requestId)}`);
    },

    async challengeForAuthorizationCode(client, authorizationCode) {
      const code = await OAuthCode.findOne({ codeHash: sha256(authorizationCode) }).lean();
      if (!code || code.clientId !== client.client_id || code.expiresAt <= new Date()) {
        throw new InvalidGrantError('Código de autorización inválido o vencido.');
      }
      return code.codeChallenge;
    },

    async exchangeAuthorizationCode(client, authorizationCode, _codeVerifier, redirectUri, resource) {
      // Un solo uso: se consume aunque luego falle una validación.
      const code = await consumeOnce<IOAuthCode & { _id: unknown }>(OAuthCode, { codeHash: sha256(authorizationCode) });
      if (!code || code.clientId !== client.client_id || code.expiresAt <= new Date()) {
        throw new InvalidGrantError('Código de autorización inválido o vencido.');
      }
      if (redirectUri && redirectUri !== code.redirectUri) throw new InvalidGrantError('redirect_uri no coincide.');
      checkResource(resource);
      if (resource && code.resource && !sameResource(resource, code.resource)) throw new InvalidTargetError('resource no coincide.');

      const user = await activeUser(code.user);
      if (!user) throw new InvalidGrantError('La cuenta no está activa.');

      // Una concesión por usuario y cliente: reautorizar reemplaza la anterior.
      await OAuthGrant.deleteMany({ user: user._id, clientId: client.client_id });
      const t = issueTokens();
      await OAuthGrant.create({
        user: user._id,
        clientId: client.client_id,
        clientName: clientName(client),
        scopes: code.scopes,
        resource: code.resource ?? mcpUrl,
        ...t.fields,
      });
      return tokenResponse(t.access, t.refresh, code.scopes);
    },

    async exchangeRefreshToken(client, refreshToken, _scopes, resource) {
      const grant = await OAuthGrant.findOne({ refreshHash: sha256(refreshToken) });
      if (!grant || grant.clientId !== client.client_id || grant.refreshExpiresAt <= new Date()) {
        throw new InvalidGrantError('Refresh token inválido o vencido.');
      }
      checkResource(resource);
      if (!(await activeUser(grant.user))) {
        await grant.deleteOne();
        throw new InvalidGrantError('La cuenta no está activa.');
      }
      // Rotación: el refresh token anterior deja de servir.
      const t = issueTokens();
      Object.assign(grant, t.fields);
      await grant.save();
      return tokenResponse(t.access, t.refresh, grant.scopes);
    },

    /** Acepta tokens OAuth (`sc_oat_…`) y tokens personales de agente (`sc_agent_…`). */
    async verifyAccessToken(token): Promise<AuthInfo> {
      if (looksLikeAgentToken(token)) {
        const pat = await resolveAgentToken(token);
        if (!pat) throw new InvalidTokenError('Token de agente inválido, vencido o revocado.');
        return {
          token, clientId: 'personal-agent-token', scopes: [SCOPE],
          expiresAt: Math.floor(pat.expiresAt.getTime() / 1000),
          extra: { user: pat.user },
        };
      }
      if (!token.startsWith(ACCESS_PREFIX)) throw new InvalidTokenError('Token inválido.');

      const grant = await OAuthGrant.findOne({ accessHash: sha256(token) });
      const now = new Date();
      if (!grant || grant.accessExpiresAt <= now) throw new InvalidTokenError('Token vencido o revocado.');
      if (grant.resource && !sameResource(grant.resource, mcpUrl)) throw new InvalidTokenError('Token emitido para otro recurso.');
      const user = await activeUser(grant.user);
      if (!user) throw new InvalidTokenError('La cuenta no está activa.');

      if (!grant.lastUsedAt || now.getTime() - grant.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
        await OAuthGrant.updateOne({ _id: grant._id }, { lastUsedAt: now });
      }
      return {
        token,
        clientId: grant.clientId,
        scopes: grant.scopes,
        expiresAt: Math.floor(grant.accessExpiresAt.getTime() / 1000),
        resource: new URL(mcpUrl),
        extra: { user },
      };
    },

    async revokeToken(client, request: OAuthTokenRevocationRequest) {
      const h = sha256(request.token);
      await OAuthGrant.deleteOne({ clientId: client.client_id, $or: [{ accessHash: h }, { refreshHash: h }] });
    },
  };
}

export async function revokeUserOAuthGrants(userId: Types.ObjectId | string): Promise<void> {
  await OAuthGrant.deleteMany({ user: userId });
}
