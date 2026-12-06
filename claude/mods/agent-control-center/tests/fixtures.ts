// Formas de diálogo derivadas de la UI de cada arnés (sintéticas; se validarán con capturas reales en F6).

export const CLAUDE_BASH = `
 Bash command

   npm audit --json
   Run npm audit

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm audit commands in F:\\repo
   3. No, and tell Claude what to do differently (esc)
`

export const CLAUDE_PLAN = `
 Ready to code?
 Here is Claude's plan:
 ╭──────────────────────────────╮
 │ 1. Refactor module           │
 ╰──────────────────────────────╯

 Would you like to proceed?
 ❯ 1. Yes, and auto-accept edits
   2. Yes, and manually approve edits
   3. No, keep planning
`

export const CODEX_RUN = `
  Would you like to run the following command?
  $ cargo test
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for this command (a)
  3. No, and tell Codex what to do differently (esc)
`

export const QUESTION = `
 Which database should we use?
 ❯ 1. Postgres
   2. SQLite
   3. Type something.
`
