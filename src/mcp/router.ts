import { Router, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from './server';
import { requireMcpAuth } from '../oauth';
import type { IUser } from '../types';

// Endpoint MCP (Streamable HTTP, sin estado). Autenticación `Authorization: Bearer …` con:
//  - token OAuth (conectores como claude.ai web/móvil; ver src/oauth), o
//  - token personal `sc_agent_…` (Cuenta → Agentes de IA; Claude Code / Desktop).
// No acepta cookies ni JWT de sesión. Un 401 incluye `resource_metadata` para que el
// cliente descubra el servidor de autorización.

const router = Router();

router.post('/', requireMcpAuth, async (req: Request, res: Response): Promise<void> => {
  const user = req.auth?.extra?.user as IUser | undefined;
  if (!user) { res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'No autorizado.' }, id: null }); return; }

  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[mcp]', err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error del servidor.' }, id: null });
    }
  }
});

// Modo sin estado: no hay stream SSE de servidor ni sesiones que cerrar.
const methodNotAllowed = (_req: Request, res: Response): void => {
  res.status(405).set('Allow', 'POST')
    .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido.' }, id: null });
};
router.get('/', methodNotAllowed);
router.delete('/', methodNotAllowed);

export default router;
