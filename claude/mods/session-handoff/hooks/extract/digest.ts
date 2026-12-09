// Digest acotado para el modelo: lo mínimo que hace falta para redactar la parte narrativa.
// Nunca se envía el historial completo. Se priorizan los mensajes del usuario (ahí están las
// decisiones, preferencias y restricciones) sobre las respuestas largas del asistente.
import { clip } from '../util'
import type { Facts, MessageLike } from './facts'

const DIGEST_MAX = 12_000
const FIRST_REQUEST_MAX = 800
const USER_MESSAGE_MAX = 280
const USER_BUDGET = 5_000
const EARLY_USER_MESSAGES = 6
const ASSISTANT_MESSAGE_MAX = 500
const ASSISTANT_COUNT = 3

const flat = (text: string, max: number) => clip(text.trim().replace(/\s+/g, ' '), max)

/**
 * Mensajes del usuario tras el primero: los primeros (restricciones y requisitos suelen darse al
 * inicio) más los más recientes hasta agotar el presupuesto, con una marca donde se omite algo.
 */
function userMessages(messages: readonly MessageLike[]): string[] {
  const users = messages.filter(message => message.role === 'user' && message.text.trim() !== '').slice(1)
  const line = (message: MessageLike) => `- ${flat(message.text, USER_MESSAGE_MAX)}`
  const head = users.slice(0, EARLY_USER_MESSAGES).map(line)
  let budget = USER_BUDGET - head.reduce((sum, item) => sum + item.length, 0)
  const tail: string[] = []
  for (const message of users.slice(EARLY_USER_MESSAGES).reverse()) {
    const item = line(message)
    if (item.length > budget) break
    budget -= item.length
    tail.unshift(item)
  }
  const omitted = users.length - head.length - tail.length
  return [...head, ...(omitted > 0 ? [`- […] ${omitted} messages omitted`] : []), ...tail]
}

export function buildDigest(messages: readonly MessageLike[], facts: Facts): string {
  const assistant = messages
    .filter(message => message.role === 'assistant' && message.text.trim() !== '')
    .slice(-ASSISTANT_COUNT)
    .map(message => `- ${flat(message.text, ASSISTANT_MESSAGE_MAX)}`)
  const parts = [
    `FIRST REQUEST:\n${clip(facts.firstRequest ?? '(none)', FIRST_REQUEST_MAX)}`,
    `USER MESSAGES (oldest first):\n${userMessages(messages).join('\n') || '(none)'}`,
    `LAST ASSISTANT MESSAGES:\n${assistant.join('\n') || '(none)'}`,
  ]
  if (facts.decisions.length > 0) {
    parts.push(`ALREADY RECORDED DECISIONS (do not repeat):\n${facts.decisions.map(item => `- ${item.question} → ${item.answer}`).join('\n')}`)
  }
  parts.push(`FILES TOUCHED: ${facts.files.slice(0, 15).join(', ') || '(none)'}`)
  if (facts.tasks) parts.push(`TASKS: done=${facts.tasks.done.length}, pending=${facts.tasks.pending.length}\n${facts.tasks.pending.slice(0, 8).map(item => `- ${item}`).join('\n')}`)
  if (facts.plan) parts.push(`PLAN EXCERPT:\n${clip(facts.plan.text, 700)}`)
  return clip(parts.join('\n\n'), DIGEST_MAX)
}
