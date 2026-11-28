import crypto from 'crypto';
import type { Types } from 'mongoose';
import AgentToken from '../models/AgentToken';
import User from '../models/User';
import { status } from '../misc/consts-user-model';
import type { IUser } from '../types';

// Tokens personales para agentes (MCP). Formato: `sc_agent_<48 bytes base64url>`.
// No son JWT: los middlewares de la API REST no los aceptan; solo los lee /mcp.

export const TOKEN_PREFIX = 'sc_agent_';
export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKEN_DAYS = 365;
export const MAX_TOKENS_PER_USER = 10;
/** No se reescribe `lastUsedAt` en cada request: basta con una precisión de minutos. */
const LAST_USED_THROTTLE_MS = 5 * 60_000;

export const hashAgentToken = (raw: string): string =>
  crypto.createHash('sha256').update(raw).digest('hex');

export function generateAgentToken(): { raw: string; hash: string; prefix: string } {
  const raw = TOKEN_PREFIX + crypto.randomBytes(48).toString('base64url');
  return { raw, hash: hashAgentToken(raw), prefix: raw.slice(0, TOKEN_PREFIX.length + 6) };
}

export function looksLikeAgentToken(raw: unknown): boolean {
  return typeof raw === 'string' && raw.startsWith(TOKEN_PREFIX) && raw.length > TOKEN_PREFIX.length + 32;
}

/** Lee `Authorization: Bearer <token>`. */
export function readBearer(header: string | undefined): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return m?.[1];
}

export async function createAgentToken(userId: Types.ObjectId | string, name: string, days = DEFAULT_TOKEN_DAYS) {
  const { raw, hash, prefix } = generateAgentToken();
  const doc = await AgentToken.create({
    user: userId,
    name,
    tokenHash: hash,
    prefix,
    expiresAt: new Date(Date.now() + days * 86_400_000),
  });
  return { raw, doc };
}

/**
 * Resuelve el usuario dueño de un token de agente (y cuándo vence el token). Devuelve null si el token no existe,
 * venció o el usuario ya no está activo (los permisos se evalúan en vivo en cada request).
 */
export async function resolveAgentToken(raw: string): Promise<{ user: IUser; expiresAt: Date } | null> {
  if (!looksLikeAgentToken(raw)) return null;
  const token = await AgentToken.findOne({ tokenHash: hashAgentToken(raw) });
  if (!token) return null;
  const now = new Date();
  if (token.expiresAt <= now) { await token.deleteOne(); return null; }

  const user = await User.findById(token.user);
  if (!user || user.status !== status.active) return null;

  if (!token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
    await AgentToken.updateOne({ _id: token._id }, { lastUsedAt: now });
  }
  return { user, expiresAt: token.expiresAt };
}

export async function revokeUserAgentTokens(userId: Types.ObjectId | string): Promise<void> {
  await AgentToken.deleteMany({ user: userId });
}
