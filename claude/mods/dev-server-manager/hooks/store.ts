// Persistencia entre sesiones en `$.store` del mod, fuera del repositorio. Todo se indexa por la ruta
// real del proyecto, así dos proyectos nunca comparten configuración ni procesos.
import type { EngineInterface } from 'claude-code'
import type { ProjectConfig, ServiceRecord } from '../types'
import { hash } from './util'

/** Clave del proyecto: ruta real sin distinguir mayúsculas (Windows) ni barras finales. */
export function projectKey(root: string): string {
  return hash(root.replace(/[\\/]+$/, '').toLowerCase())
}

export async function loadConfig($: EngineInterface, root: string): Promise<ProjectConfig | null> {
  const value = await $.store.get(`config:${projectKey(root)}`)
  return value && typeof value === 'object' ? (value as unknown as ProjectConfig) : null
}

export async function saveConfig($: EngineInterface, config: ProjectConfig): Promise<void> {
  await $.store.set(`config:${projectKey(config.root)}`, config as unknown as Record<string, unknown>)
}

export async function loadRecords($: EngineInterface, root: string): Promise<Record<string, ServiceRecord>> {
  const value = await $.store.get(`records:${projectKey(root)}`)
  return value && typeof value === 'object' ? (value as unknown as Record<string, ServiceRecord>) : {}
}

export async function saveRecords($: EngineInterface, root: string, records: Record<string, ServiceRecord>): Promise<void> {
  const key = `records:${projectKey(root)}`
  if (Object.keys(records).length === 0) await $.store.delete(key)
  else await $.store.set(key, records as unknown as Record<string, unknown>)
}
