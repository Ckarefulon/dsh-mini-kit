import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { RESTART_COMMAND, registerCommands } from '../lib/commands.js'
import { createMarker } from '../lib/marker.js'
import { createRestarter } from '../lib/restart.js'
import { createSessionIndex } from '../lib/sessions.js'
import { registerTools } from '../lib/tools.js'
import { createFakeContext } from './helpers.mjs'

const TOOL_NAMES = ['list_running_sessions', 'restart_dsh']

/** Row category each tool declares, so one special-cased tool cannot slip in silently. */
const TOOL_KINDS = { list_running_sessions: 'read', restart_dsh: 'execute' }

/**
 * @param {object} [options]
 * @param {Array<object>} [options.sessions]
 * @param {boolean} [options.desktop]
 */
function setup(options = {}) {
  const fake = createFakeContext({
    sessions: options.sessions ?? [{ id: 's1', running: true, cwd: 'C:\\Work\\Alpha', title: 'Fix the login page' }],
    workspaces: [{ path: 'C:\\Work\\Alpha', title: 'Alpha' }],
  })
  const restarter = createRestarter({
    ctx: fake.ctx,
    config: {
      autoResume: true,
      resumePrompt: 'continue',
      resumeDelayMs: 10,
      cancelTimeoutMs: 500,
      quietWaitMs: 100,
      gracefulExitMs: 10,
      relaunchDelayMs: 1,
      stateDir: '',
    },
    index: createSessionIndex(fake.ctx),
    marker: createMarker({ stateDir: mkdtempSync(join(tmpdir(), 'dsh-mini-kit-plugin-')) }),
    facts: () =>
      options.desktop === false
        ? { supported: false, reason: 'not the desktop app' }
        : { supported: true, appExe: 'C:\\app\\DeepSeek Harness.exe', mainPid: 1, hostPid: 2 },
    launch: () => ({ ok: true, message: 'stub' }),
  })
  registerTools(fake.ctx, { index: createSessionIndex(fake.ctx), restarter, config: options.config })
  registerCommands(fake.ctx, { restarter })
  return { fake, restarter }
}

test('both tools are one line, take no parameters, and return text', () => {
  const { fake } = setup()
  assert.deepEqual(
    fake.tools.map((tool) => tool.name),
    TOOL_NAMES,
  )
  // Both definitions are contributed through one live registry, not registered
  // as unscoped `tools.register()` calls.
  assert.deepEqual(fake.directTools, [])
  for (const tool of fake.tools) {
    assert.equal(tool.description.includes('\n'), false, `${tool.name} description must be one line`)
    assert.ok(tool.description.length <= 90, `${tool.name} description is too long to be free: ${tool.description.length}`)
    assert.deepEqual(tool.output.schema, { type: 'string' })
    assert.deepEqual(tool.output.render({}, 'hi'), [{ type: 'text', text: 'hi' }])
    assert.deepEqual(tool.parameters, { type: 'object', properties: {}, additionalProperties: false })
  }
})

test('every tool says how it renders: a title, a category, and one line of explanation', () => {
  const { fake } = setup()
  for (const tool of fake.tools) {
    const view = tool.presentCall({})
    assert.equal(view.card, 'generic', `${tool.name} should keep the generic card`)
    assert.equal(typeof view.title, 'string')
    assert.notEqual(view.title.trim(), '', `${tool.name} needs a readable title`)
    assert.equal(view.kind, TOOL_KINDS[tool.name], `${tool.name} declares the wrong row category`)
    assert.equal(view.rawInput, undefined, `${tool.name} has no argument worth echoing`)
    const text = view.content.map((block) => block.text).join(' ')
    assert.match(text, /[a-z]/u, `${tool.name} needs a sentence, not just a title`)
    assert.equal(text.includes('\n'), false)
  }
})

test('list_running_sessions renders workspace / title and says so when nothing runs', async () => {
  const { fake } = setup()
  const listRunning = fake.tools.find((tool) => tool.name === 'list_running_sessions')
  assert.equal(await listRunning.execute({}, {}), '1 running session(s):\n- Alpha / Fix the login page')

  const idle = setup({ sessions: [{ id: 's1', running: false }] })
  const idleTool = idle.fake.tools.find((tool) => tool.name === 'list_running_sessions')
  assert.match(await idleTool.execute({}, {}), /No session is running/u)
})

test('restart_dsh reports the restart plan and passes the caller through', async () => {
  const { fake } = setup()
  const restart = fake.tools.find((tool) => tool.name === 'restart_dsh')
  const text = await restart.execute({}, { agent: { id: 's1' }, signal: new AbortController().signal })
  assert.match(text, /DSH will restart as soon as this turn ends/u)
  assert.match(text, /Alpha \/ Fix the login page/u)
})

test('an Agent sees both tools by default, and only the ones its switches allow', async () => {
  const { fake } = setup()
  const agent = { id: 'a1', session: { id: 'a1' } }
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  assert.deepEqual(fake.visibleTools(agent), TOOL_NAMES)
  // Unscoped view lists every registered definition so restrictions can name them.
  assert.deepEqual(fake.ctx.tools.getAll().map((tool) => tool.name), TOOL_NAMES)

  // A new Agent inherits the current switches at creation.
  const gated = setup({ config: { listSessionsEnabled: false } })
  const gatedAgent = { id: 'a2', session: { id: 'a2' } }
  await gated.fake.ctx.emit('agent/created', { agent: gatedAgent, source: 'startup' })
  assert.deepEqual(gated.fake.visibleTools(gatedAgent), ['restart_dsh'])
})

test('existing Agents pick up a live Settings toggle on the next volatile update', async () => {
  let listOn = true
  let restartOn = true
  const fake = createFakeContext({ sessions: [] })
  const index = createSessionIndex(fake.ctx)
  const restarter = { restart: async () => ({ ok: true, rows: [], message: 'stub' }) }
  registerTools(fake.ctx, {
    index,
    restarter,
    config: {
      get listSessionsEnabled() { return listOn },
      get restartEnabled() { return restartOn },
    },
  })
  const agent = { id: 'a1', session: { id: 'a1' } }
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  assert.deepEqual(fake.visibleTools(agent), TOOL_NAMES)

  listOn = false
  await fake.ctx.emit('loader/volatile-update', [['listSessionsEnabled']])
  assert.deepEqual(fake.visibleTools(agent), ['restart_dsh'], 'the tool must vanish from the next step')

  restartOn = false
  await fake.ctx.emit('loader/volatile-update', [['restartEnabled']])
  assert.deepEqual(fake.visibleTools(agent), [], 'both switched off: the Agent sees neither')
})

test('a tool whose switch is off refuses a direct call even if it was captured earlier', async () => {
  let restartOn = true
  const { fake } = setup({
    config: { get restartEnabled() { return restartOn } },
  })
  const restart = fake.tools.find((tool) => tool.name === 'restart_dsh')
  restartOn = false
  await assert.rejects(() => restart.execute({}, {}), /switched off in Settings/u)
})

test('the slash command is registered under the documented name', async () => {
  const { fake } = setup()
  assert.equal(fake.commands.length, 1)
  const [command] = fake.commands
  assert.equal(command.name, RESTART_COMMAND)
  assert.equal(command.description.includes('\n'), false)

  const result = await command.handler({ agent: { id: 's1' }, rawInput: '', attachments: [], signal: new AbortController().signal })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /These sessions will continue after it reopens/u)
})

test('a command reports an unsupported platform as an error result, not a thrown one', async () => {
  const { fake } = setup({ desktop: false })
  const [command] = fake.commands
  const result = await command.handler({})
  assert.equal(result.kind, 'error')
  assert.match(result.text, /desktop app/u)
})
