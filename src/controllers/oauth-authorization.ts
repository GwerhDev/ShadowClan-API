import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../middlewares';
import { handleError } from '../helpers/http';
import { OAuthGrant } from '../models/OAuth';
import { getPendingRequest, approveRequest, denyRequest } from '../oauth/provider';

// Consentimiento OAuth para conectores de agentes de IA y gestión de los ya autorizados.
// Lo usa el Client (/oauth/consent y Cuenta → Agentes de IA) con la sesión del navegador.

const router = Router();
router.use(requireAuth);

const expired = (res: Response) =>
  res.status(404).json({ message: 'La solicitud de autorización no existe o venció. Vuelve a conectar desde tu agente.' });

router.get('/requests/:requestId', async (req: Request, res: Response): Promise<void> => {
  try {
    const pending = await getPendingRequest(String(req.params.requestId));
    if (!pending) { expired(res); return; }
    const { client, req: r } = pending;
    res.status(200).json({
      clientName: client.client_name ?? 'Agente de IA',
      clientUri: client.client_uri ?? null,
      redirectHost: new URL(r.redirectUri).host,
      scopes: r.scopes,
      expiresAt: r.expiresAt,
    });
  } catch (err) { handleError(res, err); }
});

router.post('/requests/:requestId/approve', async (req: Request, res: Response): Promise<void> => {
  try {
    const redirectUrl = await approveRequest(String(req.params.requestId), req.user!);
    if (!redirectUrl) { expired(res); return; }
    res.status(200).json({ redirectUrl });
  } catch (err) { handleError(res, err); }
});

router.post('/requests/:requestId/deny', async (req: Request, res: Response): Promise<void> => {
  try {
    const redirectUrl = await denyRequest(String(req.params.requestId));
    if (!redirectUrl) { expired(res); return; }
    res.status(200).json({ redirectUrl });
  } catch (err) { handleError(res, err); }
});

router.get('/grants', async (req: Request, res: Response): Promise<void> => {
  try {
    const grants = await OAuthGrant.find({ user: req.user!._id, refreshExpiresAt: { $gt: new Date() } })
      .select('clientName createdAt lastUsedAt refreshExpiresAt').sort({ createdAt: -1 }).lean();
    res.status(200).json(grants.map(g => ({
      _id: g._id, clientName: g.clientName, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt ?? null, expiresAt: g.refreshExpiresAt,
    })));
  } catch (err) { handleError(res, err); }
});

router.delete('/grants/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const deleted = await OAuthGrant.findOneAndDelete({ _id: req.params.id, user: req.user!._id });
    if (!deleted) { res.status(404).json({ message: 'Conexión no encontrada.' }); return; }
    res.status(200).json({ message: 'Conexión revocada.' });
  } catch (err) { handleError(res, err); }
});

export default router;
