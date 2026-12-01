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
  registerTools(fake.ctx, { index: createSessionIndex(fake.ctx), restarter })
  registerCommands(fake.ctx, { restarter })
  return { fake, restarter }
}

test('both tools are one line, take no parameters, and return text', () => {
  const { fake } = setup()
  assert.deepEqual(
    fake.tools.map((tool) => tool.name),
    TOOL_NAMES,
  )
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
