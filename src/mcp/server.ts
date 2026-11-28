import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { IUser } from '../types';
import {
  ToolError, getMyAccount, listPvpInstances, getInstanceAttendance, setAttendance,
} from './tools';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'ID inválido');
const kind = z.enum(['shadow_war', 'vigil_of_blades'])
  .describe('shadow_war = Guerra Sombría (jueves/sábado); vigil_of_blades = Vigilia de Espadas (domingo).');
const characterId = objectId
  .describe('Personaje activo con el que actúas (de get_my_account). Los permisos se evalúan sobre este personaje.');

const INSTRUCTIONS = `ShadowClan: gestión de clanes de Diablo Immortal. Actúas con los permisos de la cuenta del usuario.

Flujo para registrar asistencia a partir de capturas de pantalla:
1. get_my_account → elige el personaje (characterId) del clan correcto; para marcar asistencia debe tener canManageAttendance = true.
2. list_pvp_instances → busca la instancia (Guerra Sombría o Vigilia de Espadas) por fecha.
3. get_instance_attendance → plantilla del clan con su estado actual; compara con los nombres que aparecen en las imágenes.
4. set_attendance con dryRun = true → revisa coincidencias y nombres sin resolver; muéstrale al usuario el resumen y pide confirmación.
5. set_attendance con dryRun = false → aplica.
Nunca adivines un nombre dudoso: si un nombre de la imagen no coincide con nadie, pregúntale al usuario.
La asistencia es binaria: attended = true (asistió) o false (no asistió / se desmarca).`;

/** Convierte el resultado (o un ToolError) en la respuesta de una herramienta MCP. */
async function run<T>(fn: () => Promise<T>) {
  try {
    const data = await fn();
    return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolError) {
      return { isError: true, content: [{ type: 'text' as const, text: err.message }] };
    }
    console.error('[mcp]', err);
    return { isError: true, content: [{ type: 'text' as const, text: 'Error del servidor.' }] };
  }
}

/**
 * Servidor MCP para un usuario ya autenticado. Se crea uno por request (modo sin estado),
 * así cada llamada usa el usuario y sus permisos vigentes.
 */
export function buildMcpServer(user: IUser): McpServer {
  const server = new McpServer(
    { name: 'shadowclan', version: '1.0.0' },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool('get_my_account', {
    title: 'Mi cuenta',
    description: 'Cuenta conectada: BattleTag, rol de sistema y personajes con su clan, rol en el clan (leader/officer/member) y si pueden gestionar asistencia.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => run(() => getMyAccount(user)));

  server.registerTool('list_pvp_instances', {
    title: 'Listar instancias PvP',
    description: 'Lista las instancias de Guerra Sombría o Vigilia de Espadas del clan del personaje, de la más reciente a la más antigua. Filtra opcionalmente por fecha.',
    inputSchema: {
      characterId,
      kind,
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Día de la instancia (YYYY-MM-DD).'),
      limit: z.number().int().min(1).max(30).optional().describe('Máximo de resultados (por defecto 10).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => run(() => listPvpInstances(user, args)));

  server.registerTool('get_instance_attendance', {
    title: 'Asistencia de una instancia',
    description: 'Plantilla del clan para una instancia: nombre, clase, rol, si ya está marcado como asistente, si estaba en la formación y su respuesta al llamado.',
    inputSchema: {
      characterId,
      kind,
      instanceId: objectId.describe('ID de la instancia (de list_pvp_instances).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => run(() => getInstanceAttendance(user, args)));

  server.registerTool('set_attendance', {
    title: 'Marcar asistencia',
    description: 'Marca o desmarca asistencia de varios miembros en una instancia. Requiere que el personaje sea líder u oficial del clan. Cada miembro se indica por characterId o por su nombre tal como aparece en el juego; los nombres sin coincidencia única NO se marcan y se devuelven con sugerencias. Usa dryRun primero.',
    inputSchema: {
      characterId,
      kind,
      instanceId: objectId.describe('ID de la instancia (de list_pvp_instances).'),
      entries: z.array(z.object({
        member: z.string().trim().min(1).max(60).describe('characterId o nombre del personaje.'),
        attended: z.boolean(),
      })).min(1).max(150),
      dryRun: z.boolean().optional().describe('true = solo simula y muestra qué se marcaría (recomendado antes de aplicar).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, args => run(() => setAttendance(user, args)));

  return server;
}
