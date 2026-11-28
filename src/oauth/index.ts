import type { RequestHandler } from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { apiUrl } from '../config';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { createProvider, SCOPE } from './provider';

// Endpoints OAuth en la raíz de la API (los exige la spec de autorización de MCP):
//   /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource/mcp,
//   /authorize, /token, /register, /revoke

const issuerUrl = new URL(apiUrl || 'http://localhost:8080');
export const MCP_URL = new URL('/mcp', issuerUrl).href;

export const oauthProvider: OAuthServerProvider = createProvider(MCP_URL);

export const oauthRouter: RequestHandler = mcpAuthRouter({
  provider: oauthProvider,
  issuerUrl,
  resourceServerUrl: new URL(MCP_URL),
  resourceName: 'ShadowClan',
  scopesSupported: [SCOPE],
  // Los conectores (claude.ai) guardan el secreto de cliente: que no venza o se desconectarían.
  clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
});

/** Bearer obligatorio en /mcp: token OAuth o token personal de agente. */
export const requireMcpAuth: RequestHandler = requireBearerAuth({
  verifier: oauthProvider,
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(MCP_URL)),
});
