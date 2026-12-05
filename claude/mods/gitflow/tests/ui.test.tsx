// Pruebas de UI de punta a punta: banda compacta, panel expandido, anchos, botones habilitados
// y aprobación explícita en dos (o tres) pasos antes de cualquier mutación.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { FAKE_STASH_SHA, HEADER, installFakeEngine, mutations, porcelain, type FakeRepo } from './fake-engine'

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 100, scroll: { offset: 0, bodyRows: 8 }, view: {} }
const paneProps = (bodyColumns: number) => ({
  title: 'GitFlow',
  isFocused: true,
  bodyColumns,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
})

const BEHIND = porcelain(...HEADER('develop', 'origin/develop', 0, 2), '1 .M N... 100644 100644 100644 aaaa bbbb src/a.ts')

async function boot($: Engine, on: On, repo: FakeRepo) {
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  const rec = installFakeEngine(on, repo)
  await $.session.start({ cwd: repo.root, surface: 'terminal', isInteractive: true })
  // Deja correr la detección en segundo plano y el primer refresco/fetch.
  await clock.settle()
  await clock.advance(3_000)
  return { rec, clock }
}

test('sesión no interactiva (claude -p, SDK): sin polling ni fetch en segundo plano', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  const rec = installFakeEngine(on, { root: '/repo', status: BEHIND })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await clock.settle()
  await clock.advance(10 * 60_000)
  expect(rec.git).toEqual([])
})

test('banda compacta: rama, contadores, sync y botón para expandir', async ($, on) => {
  await boot($, on, { root: '/work/siger-v2', status: BEHIND })
  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ plugin: 'gitflow', surface, component: 'AbovePrompt', props: BAND_PROPS })
    expect((await band.find({ type: 'Text', text: /◆ GitFlow/ }))).toBeDefined()
    expect((await band.find({ type: 'Text', text: /develop/ }))).toBeDefined()
    expect((await band.find({ type: 'Text', text: /↓2/ }))).toBeDefined()
    expect(await band.find({ key: 'expand' })).toBeDefined()
    await band.unmount()
  }
})

test('panel: estructura del mockup, recomendada destacada y acciones inseguras sin botón', async ($, on) => {
  const { rec } = await boot($, on, { root: '/work/siger-v2', status: BEHIND })
  const band = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
  await band.press({ key: 'expand' })
  expect(rec.opened).toEqual(['gitflow'])
  await band.unmount()

  for (const width of [100, 60, 36]) {
    for (const surface of ['terminal', 'desktop'] as const) {
      const pane = await $.ui.mount({ plugin: 'gitflow', surface, component: 'Pane', requestId: 'gitflow', props: paneProps(width) })
      for (const text of [/REPOSITORY/, /siger-v2/, /WORKING TREE/, /REMOTE SYNC/, /↓ 2 incoming/, /SUGGESTED COMMIT/, /WATCHING/]) {
        expect(await pane.find({ type: 'Text', text })).toBeDefined()
      }
      // Remoto por delante: Pull es la recomendada; Push y Commit & Push no son botones.
      const pull = await pane.find({ key: 'pull' })
      expect(pull?.props['variant']).toBe('primary')
      expect(await pane.find({ key: 'push' })).toBeUndefined()
      expect(await pane.find({ key: 'commitPush' })).toBeUndefined()
      expect(await pane.find({ key: 'commit' })).toBeDefined()
      await pane.unmount()
    }
  }
})

test('aprobación explícita: el clic solo pide confirmación; Cancel no ejecuta nada', async ($, on) => {
  const { rec } = await boot($, on, { root: '/repo', status: BEHIND })
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  await pane.press({ key: 'pull' })
  expect(mutations(rec)).toEqual([])
  expect(await pane.find({ type: 'Text', text: /Pull 2 commits from origin\/develop \(fast-forward only\)/ })).toBeDefined()
  await pane.press({ key: 'cancel' })
  expect(await pane.find({ key: 'confirm' })).toBeUndefined()
  expect(mutations(rec)).toEqual([])

  await pane.press({ key: 'pull' })
  await pane.press({ key: 'confirm' })
  expect(mutations(rec)).toEqual(['pull --ff-only --no-rebase --no-autostash'])
  await pane.unmount()
})

test('hooks del repo presentes: exige un segundo clic de confirmación', async ($, on) => {
  const { rec } = await boot($, on, { root: '/repo', status: porcelain(...HEADER('main', 'origin/main', 2, 0)), hasHusky: true })
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  await pane.press({ key: 'push' })
  expect(await pane.find({ type: 'Text', text: /repo hooks \(\.husky\) will NOT run/ })).toBeDefined()
  await pane.press({ key: 'confirm' })
  expect(mutations(rec)).toEqual([])
  await pane.press({ key: 'confirm' })
  expect(mutations(rec)).toEqual(['push origin HEAD:refs/heads/main'])
  await pane.unmount()
})

test('remoto nuevo detectado por fetch: notificación discreta en la barra', async ($, on) => {
  const repo: FakeRepo = { root: '/repo', status: porcelain(...HEADER('main', 'origin/main', 0, 0)) }
  const { rec, clock } = await boot($, on, repo)
  // Otro dispositivo empuja: el siguiente status ve 1 commit entrante.
  repo.status = porcelain(...HEADER('main', 'origin/main', 0, 1))
  await clock.advance(3_000)
  expect(rec.toasts.some(text => /↓1 incoming on main/.test(text))).toBe(true)
  expect(mutations(rec)).toEqual([])
})

test('fetch sin conexión: estado offline con backoff y recuperación posterior', async ($, on) => {
  const repo: FakeRepo = {
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 0, 0)),
    replies: { fetch: { exitCode: 128, stderr: 'fatal: unable to access: Could not resolve host: github.com' } },
  }
  const { clock, rec } = await boot($, on, repo)
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  expect(await pane.find({ type: 'Text', text: /OFFLINE/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Remote unreachable/ })).toBeDefined()
  const fetches = () => rec.git.filter(call => call.argv[0] === 'fetch').length
  expect(fetches()).toBe(1)

  // Durante el backoff (4 min tras el primer fallo) no se reintenta en cada tick.
  await clock.advance(60_000)
  expect(fetches()).toBe(1)

  // Vuelve la red: tras el backoff el fetch se recupera solo.
  repo.replies = {}
  await clock.advance(4 * 60_000)
  expect(fetches()).toBe(2)
  await pane.redraw()
  expect(await pane.find({ type: 'Text', text: /WATCHING/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /OFFLINE/ })).toBeUndefined()
  await pane.unmount()
})

test('archivos: selección por clic y diff por archivo', async ($, on) => {
  await boot($, on, {
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 0, 0), '1 .M N... 100644 100644 100644 aaaa bbbb src/a.ts', '? .env'),
    diff: [{ path: 'src/a.ts', renamedFrom: null, added: 1, removed: 1, isBinary: false, isUntracked: false, patch: '@@ -1 +1 @@\n-a\n+b' }],
  })
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  await pane.press({ key: 'files' })
  expect(await pane.find({ type: 'Text', text: /1\/2 selected/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /sensitive/ })).toBeDefined()
  await pane.press({ key: 'sel:.env' })
  expect(await pane.find({ type: 'Text', text: /2\/2 selected/ })).toBeDefined()
  await pane.press({ key: 'diff:src/a.ts' })
  expect(await pane.find({ type: 'Code' })).toBeDefined()
  await pane.unmount()
})

test('discard: tres pasos, solo los archivos vistos y Undo tras el resultado', async ($, on) => {
  const { rec } = await boot($, on, {
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 0, 0), '1 .M N... 100644 100644 100644 aaaa bbbb src/a.ts', '? notes.md'),
  })
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  await pane.press({ key: 'discard' })
  expect(await pane.find({ type: 'Text', text: /Discard changes in 1 file \(src\/a\.ts\)/ })).toBeDefined()
  await pane.press({ key: 'confirm' })
  expect(mutations(rec)).toEqual([])
  await pane.press({ key: 'confirm' })
  expect(rec.git.find(call => call.argv[0] === 'stash' && call.argv[1] === 'push')?.stdin).toBe('src/a.ts')
  // Undo: Cancel conserva el botón; después tres pasos y stash apply de esa copia.
  await pane.press({ key: 'undo' })
  await pane.press({ key: 'cancel' })
  await pane.press({ key: 'undo' })
  await pane.press({ key: 'confirm' })
  await pane.press({ key: 'confirm' })
  expect(mutations(rec).at(-1)).toBe(`stash apply ${FAKE_STASH_SHA}`)
  await pane.unmount()
})

test('discard: sin cambios rastreados no hay botón', async ($, on) => {
  await boot($, on, { root: '/repo', status: porcelain(...HEADER('main', 'origin/main', 0, 0), '? notes.md') })
  const pane = await $.ui.mount({ plugin: 'gitflow', surface: 'terminal', component: 'Pane', requestId: 'gitflow', props: paneProps(100) })
  expect(await pane.find({ key: 'discard' })).toBeUndefined()
  await pane.unmount()
})
