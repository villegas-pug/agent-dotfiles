// Limpieza de salida de terminal (puro): elimina secuencias OSC y CSI y caracteres de control.

/** Quita escapes ANSI (OSC terminado en BEL o ST, CSI) y controles salvo salto de línea y tabulación. */
export function stripTerminal(text: string): string {
  const chars = Array.from(text)
  let out = ''
  let i = 0
  while (i < chars.length) {
    const c = chars[i] ?? ''
    if (c === '\u001b') {
      const next = chars[i + 1]
      if (next === ']') {
        i += 2
        while (i < chars.length) {
          if (chars[i] === '\u0007') {
            i += 1
            break
          }
          if (chars[i] === '\u001b' && chars[i + 1] === '\\') {
            i += 2
            break
          }
          i += 1
        }
      } else if (next === '[') {
        i += 2
        while (i < chars.length && !/[@-~]/.test(chars[i] ?? '')) i += 1
        i += 1
      } else {
        i += 1
      }
      continue
    }
    const code = c.codePointAt(0) ?? 0
    if (c === '\n' || c === '\t' || (code >= 32 && !(code >= 127 && code <= 159))) out += c
    i += 1
  }
  return out
}

/** Rechaza caracteres de control (salvo salto de línea, tabulación y retorno de carro). */
export function cleanText(value: string, name: string, isRequired: boolean): { isOk: true; value: string } | { isOk: false; message: string } {
  if (isRequired && value.trim() === '') return { isOk: false, message: `${name} debe ser texto no vacío.` }
  for (const c of value) {
    const code = c.codePointAt(0) ?? 0
    if ((code < 32 && !'\n\t\r'.includes(c)) || (code >= 127 && code <= 159)) {
      return { isOk: false, message: `${name} contiene caracteres de control.` }
    }
  }
  return { isOk: true, value }
}
