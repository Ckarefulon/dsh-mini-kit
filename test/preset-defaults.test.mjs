/**
 * Per-Workspace default Agent presets.
 *
 * The contract under test is narrow and worth stating: a Session created in a
 * Workspace that has a configured preset ends up running that preset, unless
 * someone deliberately chose another one; and nothing in this path is ever
 * allowed to fail a Session's creation.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPresetDefaults } from '../lib/preset-defaults.js'
import { createFakeContext } from './helpers.mjs'

const WORKSPACE_PATH = 'C:\\Work\\Alpha'

/**
 * A context whose Workspace registry knows one Workspace, and whose preset
 * service records what it was asked to do.
 *
 * @param {object} [options]
 * @param {boolean} [options.presetService] whether `agentPresets` is mounted
 * @param {string} [options.current] preset the Session already records
 * @param {boolean} [options.started] whether the Session already took a turn
 * @param {boolean} [options.selectFails]
 * @param {Array<string>} [options.selectedChoices] preset ids logged as explicitly chosen
 */
function setup(options = {}) {
  /** @type {Array<{ agent: any, preset: string }>} */
  const selections = []
  // The 0.4.0 Workspace shape: the entity names its default environment and has
  // no `path`; `registry.environments.mainDirectory(id)` resolves the directory.
  const environments = new Map([['env-1', WORKSPACE_PATH]])
  const services = {
    workspaceRegistry: {
      list: () => [{ id: 'ws-1', defaultEnvironmentId: 'env-1', title: 'Alpha' }],
      environments: {
        mainDirectory: (id) => {
          if (!environments.has(id)) throw new Error(`environment "${id}" is unknown`)
          return environments.get(id)
        },
      },
    },
  }
  if (options.presetService !== false) {
    services.agentPresets = {
      presetForSession: () => options.current ?? null,
      select: (agent, preset) => {
        if (options.selectFails === true) return Promise.reject(new Error('unknown agent preset: ghost'))
        selections.push({ agent, preset })
        return Promise.resolve(preset)
      },
    }
  }
  const fake = createFakeContext({ sessions: [], services })
  if (options.started === true) {
    fake.ctx.agents.turnBoundaryOf = () => ({ openTurnStartSeq: 1, lastTurn: 1 })
  }
  const warned = []
  const logger = { info: (message) => { warned.push(['info', message]) }, warn: (message) => { warned.push(['warn', message]) } }

  const agent = {
    id: 's1',
    session: {
      id: 's1',
      header: { cwd: WORKSPACE_PATH },
      ownEvents: () => (options.selectedChoices ?? []).map((agentPreset) => ({ type: 'agent-preset/selected', data: { agentPreset } })),
    },
  }

  const presetDefaults = createPresetDefaults({
    ctx: fake.ctx,
    config: { workspacePresets: options.mapping ?? { 'ws-1': 'cordis' } },
    logger,
  })
  return { fake, agent, presetDefaults, selections, warned }
}

/** Let the deferred application run. */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 5) })

test('a new Session in a mapped Workspace is swapped onto that preset', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections.map((entry) => entry.preset), ['cordis'])
  assert.equal(selections[0].agent, agent)
})

test('a Workspace with no mapping is left alone', async () => {
  const { fake, agent, presetDefaults, selections } = setup({ mapping: {} })
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('a Session outside every registered Workspace is left alone', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  agent.session.header.cwd = 'C:\\Somewhere\\Else'
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('an explicit preset choice beats the Workspace default', async () => {
  const { fake, agent, presetDefaults, selections } = setup({ selectedChoices: ['standard'] })
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [], 'a deliberate pick must survive')
})

test('a resume is not a new session and keeps its composition', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'resume' })
  await settle()
  assert.deepEqual(selections, [])
})

test('a delegated child belongs to its parent, not to the Workspace', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  agent.session.header.origin = 'subagent'
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('a Session that already took a turn is never recomposed', async () => {
  const { fake, agent, presetDefaults, selections } = setup({ started: true })
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('a Session already running the mapped preset is not touched', async () => {
  const { fake, agent, presetDefaults, selections } = setup({ current: 'cordis' })
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('no preset roster means no swap, and no error either', async () => {
  const { fake, agent, presetDefaults, selections } = setup({ presetService: false })
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('an unknown or broken preset is logged and never fails the creation', async () => {
  const { fake, agent, presetDefaults, selections, warned } = setup({ selectFails: true })
  presetDefaults.install()
  // The announcement must resolve: `agent/created` is serial, so a rejection
  // here would fail the Session's creation outright.
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
  assert.equal(warned.some(([level, message]) => level === 'warn' && message.includes('could not apply')), true)
})

test('the comparison ignores Windows path spelling differences', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  agent.session.header.cwd = 'c:/work/alpha'
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections.map((entry) => entry.preset), ['cordis'])
})

test('installing hands back a disposer that stops the listener', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  const dispose = presetDefaults.install()
  dispose()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})

test('the workspace directory is resolved through the default environment, never workspace.path', () => {
  const { fake, presetDefaults } = setup()
  assert.deepEqual(presetDefaults.workspaceFor(WORKSPACE_PATH), { id: 'ws-1', path: WORKSPACE_PATH, title: 'Alpha' })
  // The fake entity has no `path`; if the code still read it the result would be null.
  const [entity] = fake.services.workspaceRegistry.list()
  assert.equal('path' in entity, false)
})

test('a registry without an environments table leaves the Session alone instead of throwing', async () => {
  const { fake, agent, presetDefaults, selections } = setup()
  delete fake.services.workspaceRegistry.environments
  presetDefaults.install()
  await fake.ctx.emit('agent/created', { agent, source: 'startup' })
  await settle()
  assert.deepEqual(selections, [])
})
