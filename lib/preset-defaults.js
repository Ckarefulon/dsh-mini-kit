/**
 * Per-Workspace default Agent preset.
 *
 * DSH already has one global default preset (`agent-preset-registry`'s
 * `selectedDefault`), and one per-Session choice that a person makes in the
 * new-session chip. What it has no concept of is "this Workspace always starts
 * on that preset". That is what this module adds:
 *
 *   - The mapping lives in this plugin's own config (`workspacePresets`), so it
 *     is editable from the Settings page and survives upgrades like every other
 *     field.
 *   - It is applied on the Host rather than in the browser, because a Session
 *     can be created without any browser involvement at all (a shortcut, a
 *     scheduler, another client). Binding it to the one place every creation
 *     passes through is what makes "new session in this Workspace" mean the
 *     same thing everywhere.
 *
 * ## Why the switch happens after creation, not during it
 *
 * The preset is fixed at the moment an Agent mounts its composition, and the
 * registry's own supported way to change it is `agentPresets.select(agent, id)`
 * — the same call the new-session chip makes, which refuses once a Session has
 * started its first turn. Calling it from inside the `agent/created`
 * announcement would recompose a composition that is still being published, so
 * the work is deferred by one turn of the event loop: creation finishes exactly
 * as it always would, and the preset is swapped while the Session is still
 * blank.
 *
 * ## Why nothing here is allowed to throw
 *
 * `agent/created` is a serial dispatch: a listener that rejects fails the
 * Session's creation. A convenience default must never be able to do that, so
 * every path here is best-effort and every failure is logged and swallowed.
 *
 * @module dsh-mini-kit/preset-defaults
 */

import { pathKey, workspaceDirectory } from './sessions.js'

/**
 * @param {object} deps
 * @param {object} deps.ctx host context
 * @param {any} deps.config live config view
 * @param {{ info?: Function, warn?: Function }} [deps.logger]
 */
export function createPresetDefaults({ ctx, config, logger }) {
  /** @param {string} message */
  const warn = (message) => {
    try {
      logger?.warn?.(`[dsh-mini-kit] ${message}`)
    } catch {
      // A logger that throws must not break creation either.
    }
  }
  /** @param {string} message */
  const info = (message) => {
    try {
      logger?.info?.(`[dsh-mini-kit] ${message}`)
    } catch {
      // See above.
    }
  }

  /**
   * Read the mapping as a plain object, whatever shape the config arrived in.
   *
   * @returns {Record<string, string>}
   */
  function mapping() {
    const raw = config?.workspacePresets
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    /** @type {Record<string, string>} */
    const out = {}
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string' && value !== '') out[key] = value
    }
    return out
  }

  /**
   * Resolve the Workspace a Session was created in.
   *
   * The Session header's `cwd` is the Workspace's main directory at creation
   * time, so the registry is searched by canonical path rather than trusting
   * the spelling to match byte for byte — Windows makes the two spellings
   * differ by case and by separator all the time. DSH 0.4.0 removed
   * `Workspace.path`; the directory now lives on the workspace's default
   * environment (`registry.environments.mainDirectory`).
   *
   * @param {string | undefined | null} cwd
   * @returns {{ id: string, path: string, title: string } | null}
   */
  function workspaceFor(cwd) {
    const key = pathKey(cwd)
    if (key === '') return null
    let registry
    let workspaces = []
    try {
      registry = ctx.get('workspaceRegistry', false)
      workspaces = registry?.list?.() ?? []
    } catch {
      return null
    }
    for (const workspace of workspaces) {
      const directory = workspaceDirectory(registry, workspace)
      if (directory === undefined || pathKey(directory) !== key) continue
      return {
        id: String(workspace.id),
        path: directory,
        title: typeof workspace.title === 'string' ? workspace.title : '',
      }
    }
    return null
  }

  /**
   * The preset this Session should start on, or null for "leave it alone".
   *
   * @param {any} agent
   * @returns {{ preset: string, workspace: { id: string, title: string } } | null}
   */
  function desiredFor(agent) {
    const session = agent?.session
    if (session === undefined) return null
    // A delegated child belongs to its parent's composition, not to a Workspace.
    if (session.header?.origin === 'subagent') return null
    // A resume is an existing conversation; its composition is history.
    if (session.header?.parentSession !== undefined && session.header?.parentSession !== null) return null
    const workspace = workspaceFor(session.header?.cwd)
    if (workspace === null) return null
    const preset = mapping()[workspace.id]
    if (preset === undefined) return null
    return { preset, workspace }
  }

  /**
   * Whether this Session's log already records a deliberate preset choice.
   *
   * A client that passes `agentPreset` to `session.create` appends
   * `agent-preset/selected` before publication, so honouring that record is
   * what keeps an explicit pick (the new-session chip) ahead of this default.
   *
   * @param {any} session
   * @returns {boolean}
   */
  function hasExplicitChoice(session) {
    if (typeof session?.ownEvents !== 'function') return false
    try {
      return session.ownEvents().some((event) => event.type === 'agent-preset/selected')
    } catch {
      return false
    }
  }

  /**
   * Swap one blank Session onto its Workspace's preset.
   *
   * @param {any} agent
   * @returns {Promise<void>}
   */
  async function applyTo(agent) {
    const wanted = desiredFor(agent)
    if (wanted === null) return
    const presets = ctx.get('agentPresets', false)
    if (presets === undefined) return
    const session = agent.session
    if (hasExplicitChoice(session)) return
    // A Session that already took a turn has history produced under its own
    // composition, and the registry refuses the swap with `agent-preset/locked`.
    // Checking first keeps this from being a guaranteed-failing call per Session.
    try {
      const boundary = ctx.agents.turnBoundaryOf?.(session)
      if (boundary !== undefined && (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0)) return
    } catch {
      // A missing boundary helper is not a reason to skip the swap; `select`
      // performs the same check authoritatively.
    }
    let current = null
    try {
      current = presets.presetForSession?.(session) ?? null
    } catch {
      current = null
    }
    if (current === wanted.preset) return
    try {
      await presets.select(agent, wanted.preset)
      info(`workspace default applied: ${wanted.workspace.title || wanted.workspace.id} → ${wanted.preset}`)
    } catch (error) {
      // An unknown or broken preset is the user's current configuration, not a
      // fault of this Session: keep the Session on the default and say so.
      warn(`could not apply workspace default "${wanted.preset}": ${error?.message ?? String(error)}`)
    }
  }

  /**
   * Arm the listener.
   *
   * @returns {() => void} disposer
   */
  function install() {
    return ctx.on('agent/created', (payload) => {
      // Resume/clear/compact rebuild an existing conversation; only a fresh
      // creation is a "new session in this Workspace".
      if (payload?.source !== 'startup') return
      const agent = payload.agent
      if (agent === undefined) return
      // Deferred one tick: `agent/created` is still inside the creation
      // announcement, and recomposing there would swap the composition the
      // factory is halfway through publishing.
      const timer = setTimeout(() => {
        applyTo(agent).catch((error) => {
          warn(`workspace default failed: ${error?.message ?? String(error)}`)
        })
      }, 0)
      timer.unref?.()
    })
  }

  return { install, applyTo, desiredFor, workspaceFor, mapping }
}
