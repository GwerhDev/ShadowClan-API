import { Schema, model, type Types } from 'mongoose';

/**
 * Token personal para conectar un agente de IA (cliente MCP) a la cuenta del usuario.
 * El agente actúa con los mismos permisos que la cuenta. Solo se guarda el hash SHA-256;
 * el token en claro se muestra una única vez al crearlo.
 */
export interface IAgentToken {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  name: string;
  tokenHash: string;
  /** Primeros caracteres del token, para que el usuario lo reconozca en la lista. */
  prefix: string;
  expiresAt: Date;
  lastUsedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const agentTokenSchema = new Schema<IAgentToken>({
  user:       { type: Schema.Types.ObjectId, ref: 'User', required: true },
  name:       { type: String, required: true, trim: true, maxlength: 60 },
  tokenHash:  { type: String, required: true },
  prefix:     { type: String, required: true },
  expiresAt:  { type: Date, required: true },
  lastUsedAt: { type: Date, default: null },
}, { timestamps: true });

agentTokenSchema.index({ tokenHash: 1 }, { unique: true });
agentTokenSchema.index({ user: 1 });
// MongoDB elimina los tokens vencidos automáticamente.
agentTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default model<IAgentToken>('AgentToken', agentTokenSchema, 'agenttokens');
