// Etiquetas de workspace y tab de Herdr (`workspace list` y `tab list`): son lo que el usuario ve en la barra
// lateral de Herdr, así que sustituyen a los ids opacos (`w8`, `w8:t1`) en toda la interfaz.
// Coste: 2 procesos por refresco, con caché por TTL y refresco anticipado ante un id desconocido.
import type { EngineInterface } from 'claude-code'
import type { LiveAgent, Places } from '../../types'
import { parseTabs, parseWorkspaces } from '../herdr/parse'
import { herdrCall } from '../herdr/run'

/** Vigencia de las etiquetas: los usuarios renombran workspaces y tabs muy de vez en cuando. */
export const PLACES_TTL_MS = 30_000

/** Con un id desconocido se refresca antes, pero no más de una vez en este intervalo (un id sin etiqueta no martilla a Herdr). */
export const UNKNOWN_RETRY_MS = 10_000

export type PlacesCache = { places: Places; at: number }

export const NO_PLACES: Places = { workspaces: {}, tabs: {} }

export const newPlacesCache = (): PlacesCache => ({ places: NO_PLACES, at: 0 })

/** ¿Algún agente vive en un workspace o tab que las etiquetas conocidas no cubren? */
export function hasUnknownPlace(places: Places, live: readonly LiveAgent[]): boolean {
  return live.some(agent =>
    (agent.workspaceId !== '' && !(agent.workspaceId in places.workspaces))
    || (agent.tabId !== '' && !(agent.tabId in places.tabs)))
}

/**
 * Devuelve las etiquetas vigentes. Si Herdr no las entrega (versión antigua, fallo puntual) se conservan las
 * anteriores y la interfaz cae a lo que sí es verificable; nunca se inventan.
 */
export async function collectPlaces($: EngineInterface, cache: PlacesCache, live: readonly LiveAgent[], now: number): Promise<Places> {
  const age = now - cache.at
  const isDue = age >= PLACES_TTL_MS || (age >= UNKNOWN_RETRY_MS && hasUnknownPlace(cache.places, live))
  if (!isDue) return cache.places
  cache.at = now
  const [workspaces, tabs] = [await herdrCall($, ['workspace', 'list']), await herdrCall($, ['tab', 'list'])]
  cache.places = {
    workspaces: workspaces.isOk ? parseWorkspaces(workspaces.value['workspaces']) : cache.places.workspaces,
    tabs: tabs.isOk ? parseTabs(tabs.value['tabs']) : cache.places.tabs,
  }
  return cache.places
}
