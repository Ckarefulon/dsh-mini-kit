import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Config, DEFAULTS, apply, internals, liveConfig, liveValue, readConfig } from '../lib/index.js'
import { createMarker } from '../lib/marker.js'
import { createFakeContext, sleep } from './helpers.mjs'

/** @returns {string} */
function stateDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('readConfig fills every default and accepts the row shapes the Loader can hand over', () => {
  assert.deepEqual(readConfig(undefined), DEFAULTS)
  assert.deepEqual(readConfig({}), DEFAULTS)
  assert.deepEqual(readConfig({ gracefulExitMs: 900 }).gracefulExitMs, 900)
  assert.deepEqual(readConfig({ resumePrompt: 'go' }).resumePrompt, 'go')
  // A volatile root exposes `get()`; the values are behind it, not on it.
  assert.equal(readConfig({ get: () => ({ quietWaitMs: 77 }) }).quietWaitMs, 77)
  // Unknown keys cannot leak into the resolved config.
  assert.equal('nonsense' in readConfig({ nonsense: 1 }), false)
})

test('the exported schema covers every default, so a profile edit and the fallback agree', () => {
  assert.equal(typeof Config, 'function')
  const fromSchema = Config({})
  assert.deepEqual(Object.keys(fromSchema).sort(), Object.keys(DEFAULTS).sort())
  for (const key of Object.keys(DEFAULTS)) {
    // Every field is volatile, so the runtime value arrives as a reference the
    // Loader updates in place; the Settings page can only edit volatile fields.
    assert.deepEqual(liveValue(fromSchema[key]), DEFAULTS[key], `${key} drifted from the schema default`)
  }
})

test('every schema field is volatile, which is what makes the Settings page editable', () => {
  const schema = Config.toJSON()
  const fields = schema.dict ?? {}
  for (const [key, ref] of Object.entries(fields)) {
    const node = schema.refs?.[String(ref)] ?? {}
    assert.equal(node.meta?.volatile, true, `${key} must be volatile or Settings cannot write it live`)
  }
})

test('the live config view follows the reference instead of freezing the boot value', () => {
  // A volatile field is a reference the Loader mutates; the view must read through it.
  let current = true
  const reference = { get: () => current }
  const config = liveConfig({ restartEnabled: reference, snapshotKeep: 7 })
  assert.equal(config.restartEnabled, true)
  current = false
  assert.equal(config.restartEnabled, false, 'a flipped switch must be visible without a reload')
  // A plain (non-reference) field still works, and an absent one falls back.
  assert.equal(config.snapshotKeep, 7)
  assert.equal(config.gracefulExitMs, DEFAULTS.gracefulExitMs)
})

test('apply registers two tools, one command, every timer, and the page policy', () => {
  const fake = createFakeContext({ sessions: [] })
  apply(fake.ctx, { stateDir: stateDir('dsh-mini-kit-apply-'), resumeDelayMs: 5, snapshotEnabled: false })
  assert.deepEqual(
    fake.tools.map((tool) => tool.name),
    ['list_running_sessions', 'restart_dsh'],
  )
  assert.deepEqual(
    fake.commands.map((command) => command.name),
    ['restart'],
  )
  // tools, commands, resume, snapshots, workspace presets, and the page policy —
  // the first five are armed unconditionally, each checking its own switch when
  // it fires, because a Settings toggle must not need a reload.
  assert.equal(fake.effects.length, 6)
  // This package ships its own page, so the Host must not also generate one.
  assert.deepEqual(fake.presentations, [{ auto: false }])
})

test('a switched-off capability is hidden from every Agent and refuses at the step boundary', async () => {
  const fake = createFakeContext({
    sessions: [{ id: 's1', running: true, cwd: 'C:\\Work\\Alpha', title: 'Fix the login page' }],
    workspaces: [{ path: 'C:\\Work\\Alpha', title: 'Alpha' }],
  })
  let restartOn = true
  apply(fake.ctx, { stateDir: stateDir('dsh-mini-kit-switch-'), restartEnabled: { get: () => restartOn } })
  const s1 = fake.agentById.get('s1')
  // s1 existed when the plugin loaded, so it already has its set.
  assert.deepEqual(fake.visibleTools(s1), ['list_running_sessions', 'restart_dsh'])
  restartOn = false
  await fake.ctx.emit('loader/volatile-update', [['restartEnabled']])
  assert.deepEqual(fake.visibleTools(s1), ['list_running_sessions'], 'the tool must vanish from the next step')

  let sessionsOn = true
  const gated = createFakeContext({ sessions: [] })
  apply(gated.ctx, { stateDir: stateDir('dsh-mini-kit-switch2-'), listSessionsEnabled: { get: () => sessionsOn } })
  const fresh = { id: 's2', session: { id: 's2' } }
  await gated.ctx.emit('agent/created', { agent: fresh, source: 'startup' })
  assert.deepEqual(gated.visibleTools(fresh), ['list_running_sessions', 'restart_dsh'])
  sessionsOn = false
  await gated.ctx.emit('loader/volatile-update', [['listSessionsEnabled']])
  assert.deepEqual(gated.visibleTools(fresh), ['restart_dsh'])

  const [command] = fake.commands
  const refused = await command.handler({})
  assert.equal(refused.kind, 'error')
  assert.match(refused.text, /switched off in Settings/u)
})

test('a marker from the previous process reseeds the follow-up prompt', async () => {
  const dir = stateDir('dsh-mini-kit-resume-')
  createMarker({ stateDir: dir }).write([{ id: 's1', title: 'Fix the login page', workspace: 'Alpha' }])

  const fake = createFakeContext({
    sessions: [{ id: 's1', running: true, cwd: 'C:\\Work\\Alpha', title: 'Fix the login page' }],
    workspaces: [{ path: 'C:\\Work\\Alpha', title: 'Alpha' }],
  })
  apply(fake.ctx, { stateDir: dir, autoResume: true, resumeDelayMs: 5, resumePrompt: 'keep going' })
  await sleep(60)

  assert.equal(fake.followups.length, 1)
  assert.equal(fake.followups[0].id, 's1')
  assert.deepEqual(fake.followups[0].content, [{ type: 'text', text: 'keep going' }])
  assert.deepEqual(fake.followups[0].source, { kind: 'dsh-mini-kit' })
  // The session log rejects a user message without an id and a role, so the
  // resume prompt has to carry both.
  assert.equal(fake.followups[0].role, 'user')
  assert.equal(typeof fake.followups[0].messageId, 'string')
  assert.notEqual(fake.followups[0].messageId, '')

  // The marker is consumed exactly once, so a later boot has nothing to resume.
  assert.equal(createMarker({ stateDir: dir }).read(), null)
})

test('a resume resolves a cold Session through sessionController before giving up', async () => {
  const dir = stateDir('dsh-mini-kit-coldresume-')
  createMarker({ stateDir: dir }).write([{ id: 'cold' }])

  /** @type {string[]} */
  const resolved = []
  const fake = createFakeContext({
    sessions: [],
    services: {
      sessionController: {
        async resolveAgent(id) {
          resolved.push(String(id))
          return {
            agent: {
              id,
              status: 'idle',
              followup(payload) {
                fake.followups.push({ id: String(id), content: payload?.content, source: payload?.source })
              },
            },
          }
        },
      },
    },
  })
  apply(fake.ctx, { stateDir: dir, autoResume: true, resumeDelayMs: 5 })
  await sleep(60)

  assert.deepEqual(resolved, ['cold'])
  assert.equal(fake.followups.length, 1)
})

test('internals expose the seams the suite drives', () => {
  assert.equal(typeof internals.readConfig, 'function')
  assert.equal(typeof internals.desktopFacts, 'function')
  assert.equal(internals.DEFAULTS, DEFAULTS)
})
