import { Router, type Request, type Response } from 'express';
import AgentToken from '../models/AgentToken';
import { requireAuth } from '../middlewares';
import { handleError, parse } from '../helpers/http';
import { createAgentToken, DEFAULT_TOKEN_DAYS, MAX_TOKENS_PER_USER } from '../helpers/agentToken';
import * as V from '../validation/schemas';

// Tokens personales para conectar agentes de IA (MCP) a la cuenta.
// Se gestionan solo con la sesión del navegador (cookie/JWT): un token de agente
// no sirve aquí, así un agente nunca puede emitir nuevos tokens.

const router = Router();
router.use(requireAuth);

const view = (t: { _id: unknown; name: string; prefix: string; createdAt: Date; expiresAt: Date; lastUsedAt?: Date | null }) => ({
  _id: t._id, name: t.name, prefix: t.prefix, createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt ?? null,
});

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const tokens = await AgentToken.find({ user: req.user!._id, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean();
    res.status(200).json(tokens.map(view));
  } catch (err) { handleError(res, err); }
});

router.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, days } = parse(V.agentTokenCreate, req.body);
    const count = await AgentToken.countDocuments({ user: req.user!._id, expiresAt: { $gt: new Date() } });
    if (count >= MAX_TOKENS_PER_USER) {
      res.status(400).json({ message: `Puedes tener hasta ${MAX_TOKENS_PER_USER} tokens activos. Revoca alguno para crear otro.` }); return;
    }
    const { raw, doc } = await createAgentToken(req.user!._id, name, days ?? DEFAULT_TOKEN_DAYS);
    // El token en claro solo se entrega en esta respuesta.
    res.status(201).json({ ...view(doc), token: raw });
  } catch (err) { handleError(res, err); }
});

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const deleted = await AgentToken.findOneAndDelete({ _id: req.params.id, user: req.user!._id });
    if (!deleted) { res.status(404).json({ message: 'Token no encontrado.' }); return; }
    res.status(200).json({ message: 'Token revocado.' });
  } catch (err) { handleError(res, err); }
});

export default router;
