import { matchMember, normalizeName, levenshtein } from '../mcp/tools';
import { generateAgentToken, hashAgentToken, looksLikeAgentToken, readBearer, TOKEN_PREFIX } from '../helpers/agentToken';

const roster = [
  { id: 'a'.repeat(24), name: 'Shadowfang',  current: true },
  { id: 'b'.repeat(24), name: 'Ñandú',       current: true },
  { id: 'c'.repeat(24), name: 'Dark-Knight', current: true },
  { id: 'd'.repeat(24), name: 'DarkKnight2', current: false },
];

describe('matchMember', () => {
  it('matches by id', () => {
    const r = matchMember('b'.repeat(24), roster);
    expect(r.status === 'matched' && r.candidate.name).toBe('Ñandú');
  });

  it('matches case-insensitive exact name', () => {
    const r = matchMember('  shadowFANG ', roster);
    expect(r.status === 'matched' && r.how).toBe('exact');
  });

  it('matches ignoring accents and symbols', () => {
    expect(matchMember('Nandu', roster)).toMatchObject({ status: 'matched', how: 'normalized' });
    expect(matchMember('Dark Knight', roster)).toMatchObject({ status: 'matched', candidate: { id: 'c'.repeat(24) } });
  });

  it('never guesses: close names come back as suggestions', () => {
    const r = matchMember('Shadowfamg', roster);
    expect(r.status).toBe('not_found');
    expect(r.status === 'not_found' && r.suggestions[0].name).toBe('Shadowfang');
  });

  it('reports ambiguity', () => {
    const dup = [...roster, { id: 'e'.repeat(24), name: 'shadowfang', current: false }];
    expect(matchMember('Shadowfang', dup).status).toBe('ambiguous');
  });

  it('returns no suggestions for unrelated names', () => {
    expect(matchMember('Zzzzzzzz', roster)).toEqual({ status: 'not_found', suggestions: [] });
  });
});

describe('name helpers', () => {
  it('normalizeName', () => { expect(normalizeName('Él-Niño_99')).toBe('elnino99'); });
  it('levenshtein', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
  });
});

describe('agent tokens', () => {
  it('generates prefixed tokens with stable hash', () => {
    const t = generateAgentToken();
    expect(t.raw.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(looksLikeAgentToken(t.raw)).toBe(true);
    expect(t.hash).toBe(hashAgentToken(t.raw));
    expect(t.raw).not.toContain(t.hash);
    expect(t.raw.startsWith(t.prefix)).toBe(true);
    expect(generateAgentToken().raw).not.toBe(t.raw);
  });

  it('rejects JWTs and short strings', () => {
    expect(looksLikeAgentToken('eyJhbGciOiJIUzI1NiJ9.x.y')).toBe(false);
    expect(looksLikeAgentToken(TOKEN_PREFIX + 'abc')).toBe(false);
  });

  it('reads bearer header', () => {
    expect(readBearer('Bearer abc')).toBe('abc');
    expect(readBearer('bearer abc')).toBe('abc');
    expect(readBearer('Basic abc')).toBeUndefined();
    expect(readBearer(undefined)).toBeUndefined();
  });
});

describe('MCP server (protocolo)', () => {
  it('expone las herramientas con sus esquemas e instrucciones', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { buildMcpServer } = await import('../mcp/server');
    const { Types } = await import('mongoose');

    const user = { _id: new Types.ObjectId(), role: 'user', battletag: 'T#1', character: [] } as never;
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    const server = buildMcpServer(user);
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);

    expect(client.getInstructions()).toContain('set_attendance');
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['get_instance_attendance', 'get_my_account', 'list_pvp_instances', 'set_attendance']);
    const set = tools.find(t => t.name === 'set_attendance')!;
    expect(set.inputSchema.required).toEqual(expect.arrayContaining(['characterId', 'kind', 'instanceId', 'entries']));

    // Validación de entrada antes de tocar la base.
    const bad = await client.callTool({ name: 'list_pvp_instances', arguments: { characterId: 'nope', kind: 'shadow_war' } });
    expect(bad.isError).toBe(true);

    await client.close(); await server.close();
  });
});
