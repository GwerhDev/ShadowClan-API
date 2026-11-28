/**
 * Flujo OAuth completo del conector MCP, tal como lo hace claude.ai:
 * descubrimiento → registro dinámico → authorize → consentimiento → token (PKCE) →
 * llamadas MCP → refresh con rotación → revocación. Usa MongoDB en memoria.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Express } from 'express';

jest.setTimeout(120_000);

let mongod: MongoMemoryServer;
let app: Express;
let MCP_URL: string;
let createAccessToken: (id: string, minutes: number) => Promise<string>;

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const verifier  = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

const ids: Record<string, mongoose.Types.ObjectId> = {};
let sessionCookie = '';

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = (await import('../app')).default;
  MCP_URL = (await import('../oauth')).MCP_URL;
  createAccessToken = (await import('../integrations/jwt')).createAccessToken;

  const User = (await import('../models/User')).default;
  const Character = (await import('../models/Character')).default;
  const Clan = (await import('../models/Clan')).default;
  const ShadowWar = (await import('../models/ShadowWar')).default;

  ids.leader = new mongoose.Types.ObjectId();
  ids.member = new mongoose.Types.ObjectId();
  const clan = await Clan.create({ name: 'Sombra', status: 'active', leader: ids.leader, officer: [], member: [ids.member] });
  ids.clan = clan._id as mongoose.Types.ObjectId;
  await Character.create([
    { _id: ids.leader, name: 'Líder', status: 'claimed', clan: ids.clan },
    { _id: ids.member, name: 'Ñandú-Oscuro', status: 'claimed', clan: ids.clan },
  ]);
  const user = await User.create({ battlenetId: '1', battletag: 'Tester#1234', provider: 'bnet', status: 'active', role: 'user', character: [ids.leader] });
  ids.user = user._id as mongoose.Types.ObjectId;
  const sw = await ShadowWar.create({ clan: ids.clan, date: new Date('2026-11-26T12:00:00Z'), result: 'pending', battle: {} });
  ids.sw = sw._id as mongoose.Types.ObjectId;

  sessionCookie = `u_tkn=${await createAccessToken(String(ids.user), 15)}`;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
});

function mcpCall(token: string, method: string, params: object = {}) {
  return request(app).post('/mcp')
    .set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params });
}

const toolJson = (res: request.Response) => JSON.parse(res.body.result.content[0].text);

describe('OAuth + MCP end-to-end', () => {
  let client: { client_id: string; client_secret?: string };
  let code = '';
  let tokens: { access_token: string; refresh_token: string };

  it('anuncia metadata de recurso protegido y de servidor de autorización', async () => {
    const pr = await request(app).get('/.well-known/oauth-protected-resource/mcp').expect(200);
    expect(pr.body.resource).toBe(MCP_URL);
    const as = await request(app).get('/.well-known/oauth-authorization-server').expect(200);
    expect(as.body.code_challenge_methods_supported).toContain('S256');
    expect(as.body.registration_endpoint).toMatch(/\/register$/);
  });

  it('401 en /mcp sin token apunta a la metadata', async () => {
    const res = await request(app).post('/mcp').send({}).expect(401);
    expect(res.headers['www-authenticate']).toContain('resource_metadata=');
  });

  it('registro dinámico: acepta https y rechaza redirect inseguros', async () => {
    await request(app).post('/register')
      .send({ redirect_uris: ['http://evil.example/cb'], client_name: 'X' }).expect(400);
    const res = await request(app).post('/register')
      .send({ redirect_uris: [REDIRECT], client_name: 'Claude', token_endpoint_auth_method: 'client_secret_post' })
      .expect(201);
    client = res.body;
    expect(client.client_id).toBeTruthy();
    expect(client.client_secret).toBeTruthy();
  });

  it('authorize redirige al consentimiento y el usuario aprueba', async () => {
    const res = await request(app).get('/authorize').query({
      response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT,
      code_challenge: challenge, code_challenge_method: 'S256', state: 'st-123', resource: MCP_URL,
    }).expect(302);
    const consent = new URL(res.headers.location);
    expect(consent.pathname).toBe('/oauth/consent');
    const rid = consent.searchParams.get('request')!;

    // Sin sesión no se puede consultar ni aprobar.
    await request(app).get(`/oauth-authorization/requests/${rid}`).expect(401);

    const info = await request(app).get(`/oauth-authorization/requests/${rid}`).set('Cookie', sessionCookie).expect(200);
    expect(info.body).toMatchObject({ clientName: 'Claude', redirectHost: 'claude.ai' });

    const ok = await request(app).post(`/oauth-authorization/requests/${rid}/approve`).set('Cookie', sessionCookie).expect(200);
    const back = new URL(ok.body.redirectUrl);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st-123');
    code = back.searchParams.get('code')!;

    // La solicitud es de un solo uso.
    await request(app).post(`/oauth-authorization/requests/${rid}/approve`).set('Cookie', sessionCookie).expect(404);
  });

  it('token: rechaza PKCE incorrecto y canjea el código con el verifier', async () => {
    const base = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, client_secret: client.client_secret, resource: MCP_URL };
    await request(app).post('/token').type('form').send({ ...base, code_verifier: 'x'.repeat(43) }).expect(400);
    const res = await request(app).post('/token').type('form').send({ ...base, code_verifier: verifier }).expect(200);
    tokens = res.body;
    expect(res.body.token_type).toBe('Bearer');
    // El código ya se consumió.
    await request(app).post('/token').type('form').send({ ...base, code_verifier: verifier }).expect(400);
  });

  it('el agente usa las herramientas con los permisos de la cuenta', async () => {
    const init = await mcpCall(tokens.access_token, 'initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' },
    }).expect(200);
    expect(init.body.result.serverInfo.name).toBe('shadowclan');

    const account = toolJson(await mcpCall(tokens.access_token, 'tools/call', { name: 'get_my_account', arguments: {} }));
    expect(account.characters[0]).toMatchObject({ name: 'Líder', clanRole: 'leader', canManageAttendance: true });

    const set = toolJson(await mcpCall(tokens.access_token, 'tools/call', {
      name: 'set_attendance',
      arguments: {
        characterId: String(ids.leader), kind: 'shadow_war', instanceId: String(ids.sw),
        entries: [{ member: 'nandu oscuro', attended: true }, { member: 'Fantasma', attended: true }],
      },
    }));
    expect(set.applied).toEqual([expect.objectContaining({ name: 'Ñandú-Oscuro', attended: true })]);
    expect(set.unresolved[0].input).toBe('Fantasma');

    const att = toolJson(await mcpCall(tokens.access_token, 'tools/call', {
      name: 'get_instance_attendance',
      arguments: { characterId: String(ids.leader), kind: 'shadow_war', instanceId: String(ids.sw) },
    }));
    expect(att.members.find((m: { name: string }) => m.name === 'Ñandú-Oscuro').attended).toBe(true);
  });

  it('no permite actuar con un personaje ajeno', async () => {
    const res = await mcpCall(tokens.access_token, 'tools/call', {
      name: 'set_attendance',
      arguments: { characterId: String(ids.member), kind: 'shadow_war', instanceId: String(ids.sw), entries: [{ member: 'Líder', attended: true }] },
    });
    expect(res.body.result.isError).toBe(true);
  });

  it('refresh rota los tokens e invalida los anteriores', async () => {
    const res = await request(app).post('/token').type('form').send({
      grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, client_secret: client.client_secret,
    }).expect(200);
    expect(res.body.refresh_token).not.toBe(tokens.refresh_token);
    await mcpCall(tokens.access_token, 'tools/list').expect(401);
    await request(app).post('/token').type('form').send({
      grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, client_secret: client.client_secret,
    }).expect(400);
    tokens = res.body;
    await mcpCall(tokens.access_token, 'tools/list').expect(200);
  });

  it('el usuario ve y revoca la conexión desde la app', async () => {
    const list = await request(app).get('/oauth-authorization/grants').set('Cookie', sessionCookie).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].clientName).toBe('Claude');
    await request(app).delete(`/oauth-authorization/grants/${list.body[0]._id}`).set('Cookie', sessionCookie).expect(200);
    await mcpCall(tokens.access_token, 'tools/list').expect(401);
  });

  it('el token personal (sc_agent_) sigue funcionando en /mcp', async () => {
    const created = await request(app).post('/agent-token').set('Cookie', sessionCookie).send({ name: 'Claude Code' }).expect(201);
    const res = await mcpCall(created.body.token, 'tools/list').expect(200);
    expect(res.body.result.tools).toHaveLength(4);
  });

  it('desactivar la cuenta corta el acceso del agente', async () => {
    const created = await request(app).post('/agent-token').set('Cookie', sessionCookie).send({ name: 'Otro' }).expect(201);
    const User = (await import('../models/User')).default;
    await User.updateOne({ _id: ids.user }, { status: 'inactive' });
    await mcpCall(created.body.token, 'tools/list').expect(401);
    await User.updateOne({ _id: ids.user }, { status: 'active' });
  });
});
