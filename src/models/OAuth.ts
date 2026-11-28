import { Schema, model, type Types } from 'mongoose';

// Modelos del servidor OAuth 2.1 que protege /mcp (conectores de agentes de IA, p. ej.
// claude.ai web/móvil). Códigos y tokens se guardan solo como hash SHA-256.

// ── Cliente registrado dinámicamente (RFC 7591) ─────────────────────────────

export interface IOAuthClient {
  clientId: string;
  /** OAuthClientInformationFull tal como lo entrega el SDK (incluye client_secret si es confidencial). */
  info: Record<string, unknown>;
  createdAt: Date;
}

const oauthClientSchema = new Schema<IOAuthClient>({
  clientId: { type: String, required: true },
  info:     { type: Schema.Types.Mixed, required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, minimize: false });
oauthClientSchema.index({ clientId: 1 }, { unique: true });

export const OAuthClient = model<IOAuthClient>('OAuthClient', oauthClientSchema, 'oauthclients');

// ── Solicitud de autorización pendiente de consentimiento ───────────────────

export interface IOAuthRequest {
  requestHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: string;
  expiresAt: Date;
}

const oauthRequestSchema = new Schema<IOAuthRequest>({
  requestHash:   { type: String, required: true },
  clientId:      { type: String, required: true },
  redirectUri:   { type: String, required: true },
  codeChallenge: { type: String, required: true },
  state:         { type: String },
  scopes:        { type: [String], default: [] },
  resource:      { type: String },
  expiresAt:     { type: Date, required: true },
});
oauthRequestSchema.index({ requestHash: 1 }, { unique: true });
oauthRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthRequest = model<IOAuthRequest>('OAuthRequest', oauthRequestSchema, 'oauthrequests');

// ── Código de autorización (un solo uso, 5 minutos) ─────────────────────────

export interface IOAuthCode {
  codeHash: string;
  clientId: string;
  user: Types.ObjectId;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource?: string;
  expiresAt: Date;
}

const oauthCodeSchema = new Schema<IOAuthCode>({
  codeHash:      { type: String, required: true },
  clientId:      { type: String, required: true },
  user:          { type: Schema.Types.ObjectId, ref: 'User', required: true },
  redirectUri:   { type: String, required: true },
  codeChallenge: { type: String, required: true },
  scopes:        { type: [String], default: [] },
  resource:      { type: String },
  expiresAt:     { type: Date, required: true },
});
oauthCodeSchema.index({ codeHash: 1 }, { unique: true });
oauthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthCode = model<IOAuthCode>('OAuthCode', oauthCodeSchema, 'oauthcodes');

// ── Concesión: un conector autorizado por un usuario (access + refresh token) ─

export interface IOAuthGrant {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  clientId: string;
  clientName: string;
  scopes: string[];
  resource?: string;
  accessHash: string;
  accessExpiresAt: Date;
  refreshHash: string;
  /** Vigencia deslizante: se extiende en cada refresh. TTL de la concesión. */
  refreshExpiresAt: Date;
  lastUsedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const oauthGrantSchema = new Schema<IOAuthGrant>({
  user:             { type: Schema.Types.ObjectId, ref: 'User', required: true },
  clientId:         { type: String, required: true },
  clientName:       { type: String, required: true },
  scopes:           { type: [String], default: [] },
  resource:         { type: String },
  accessHash:       { type: String, required: true },
  accessExpiresAt:  { type: Date, required: true },
  refreshHash:      { type: String, required: true },
  refreshExpiresAt: { type: Date, required: true },
  lastUsedAt:       { type: Date, default: null },
}, { timestamps: true });
oauthGrantSchema.index({ accessHash: 1 }, { unique: true });
oauthGrantSchema.index({ refreshHash: 1 }, { unique: true });
oauthGrantSchema.index({ user: 1 });
oauthGrantSchema.index({ refreshExpiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthGrant = model<IOAuthGrant>('OAuthGrant', oauthGrantSchema, 'oauthgrants');
