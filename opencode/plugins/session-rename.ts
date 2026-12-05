// Plugin V2 de OpenCode: expone la tool session_rename para renombrar la sesión actual.
// Sin imports a propósito: el archivo vive en el repo (vía symlink) y no tiene node_modules.

// Formato validado por la skill session-rename: feature-action o feature-context-action.
const TITLE_PATTERN = /^[a-z]+(-[a-z]+){1,2}$/
const TITLE_MAX_LENGTH = 40

export default {
  id: "session-rename",
  async setup(ctx: any) {
    await ctx.tool.transform((editor: any) =>
      editor.add({
        name: "session_rename",
        description:
          "Aplica el título de la sesión actual. Formato feature-action en minúsculas, separado por guiones.",
        input: {
          type: "object",
          properties: {
            title: { type: "string", pattern: TITLE_PATTERN.source, maxLength: TITLE_MAX_LENGTH },
          },
          required: ["title"],
          additionalProperties: false,
        },
        // Solo renombra la sesión que invoca la tool (context.sessionID); no acepta IDs por argumento.
        async execute(input: { title: string }, context: { sessionID: string }) {
          // Validación defensiva: no confiar en que el validador del esquema aplique pattern/maxLength.
          if (!TITLE_PATTERN.test(input.title) || input.title.length > TITLE_MAX_LENGTH)
            throw new Error(`Título inválido: ${input.title}`)
          await ctx.session.update({ sessionID: context.sessionID, title: input.title })
          return { content: `Título aplicado: ${input.title}` }
        },
      }),
    )
  },
}
