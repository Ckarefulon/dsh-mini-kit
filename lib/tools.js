/**
 * The model-facing tools.
 *
 * Only operations the model itself may reasonably decide to run live here. The
 * session-log snapshots this package also performs are a timer, not a tool: no
 * model call would ever mean "copy the store now", and a tool nobody should
 * call is prompt weight with no user.
 *
 * Each tool carries a `presentCall` title and one sentence of explanation so a
 * UI that reads render intents (an editor card, a CLI log line) can draw the
 * call instead of falling back to its wire name.
 *
 * ## Visibility
 *
 * DSH removed the `{ when }` option from `tools.register()`: a tool whose
 * availability depends on state is now contributed through a registry included
 * in `ctx.tools`, and the provider names the Agents that may see each tool.
 * This module therefore keeps a tiny per-Agent registry of its own: the
 * unscoped view lists both definitions (so restrictions and tool order can
 * name them before any Agent sees one), and an Agent sees only the tools its
 * switches allow. Switches are re-read when the Loader commits a volatile
 * config change, so a Settings toggle takes effect on the next step without a
 * reload.
 *
 * @module dsh-mini-kit/tools
 */

import { formatRow } from './sessions.js'

/** Every tool here returns one rendered string, declared once. */
const textOutput = {
  schema: { type: 'string' },
  /**
   * @param {unknown} _args
   * @param {string} value
   * @returns {Array<{ type: 'text', text: string }>}
   */
  render(_args, value) {
    return [{ type: 'text', text: value }]
  },
}

/** No tool here accepts arguments, and the schema says so rather than accepting junk. */
const noParameters = { type: 'object', properties: {}, additionalProperties: false }

/**
 * @param {string} title
 * @param {'read' | 'execute' | 'other'} kind
 * @param {string} text
 * @returns {{ card: 'generic', title: string, kind: string, content: Array<{ type: 'text', text: string }> }}
 */
function present(title, kind, text) {
  return { card: 'generic', title, kind, content: [{ type: 'text', text }] }
}

/**
 * A live tool source for `ctx.tools.include()`, keyed by Agent.
 *
 * It mirrors the `AgentToolRegistry` DSH ships in `@deepseek-ai/dsh-tools`
 * without importing that package: this plugin keeps no host package as a
 * dependency, and `include()` only asks a source for `get(name, scope)` and
 * `getAll(scope)`. An Agent with no recorded set sees nothing; the unscoped
 * view (`scope === undefined`) lists every registered definition.
 *
 * @param {Array<{ name: string }>} definitions every tool this plugin registers
 */
function createVisibilityRegistry(definitions) {
  const byName = new Map(definitions.map((definition) => [definition.name, definition]))
  /** @type {WeakMap<object, Set<string>>} */
  const visible = new WeakMap()
  return {
    /**
     * Replace the tools one Agent sees.
     *
     * @param {object} agent exact Agent whose set changes
     * @param {string[]} names registered tool names to show
     */
    set(agent, names) {
      visible.set(agent, new Set(names))
    },
    /** @param {string} name @param {object} [scope] */
    get(name, scope) {
      const definition = byName.get(name)
      if (definition === undefined) return undefined
      if (scope === undefined) return definition
      return visible.get(scope)?.has(name) === true ? definition : undefined
    },
    /** @param {object} [scope] */
    getAll(scope) {
      if (scope === undefined) return [...byName.values()]
      const names = visible.get(scope)
      if (names === undefined) return []
      return [...byName.values()].filter((definition) => names.has(definition.name))
    },
  }
}

/**
 * @param {object} ctx host context
 * @param {object} deps
 * @param {ReturnType<import('./sessions.js').createSessionIndex>} deps.index
 * @param {ReturnType<import('./restart.js').createRestarter>} deps.restarter
 * @param {any} [deps.config] live config; when omitted both tools stay on
 * @returns {() => void} disposer for every registration
 */
export function registerTools(ctx, { index, restarter, config }) {
  /**
   * Whether the user left this capability switched on.
   *
   * The switch is read while each Agent's set is refreshed, which happens at
   * load, when an Agent is created, and when the Loader commits a volatile
   * config change — so the switch in Settings removes a tool from the very
   * next request instead of waiting for a reload. An absent config keeps
   * everything on, which is what the tests and a stripped-down host expect.
   *
   * @param {string} key config field holding the switch
   * @returns {boolean}
   */
  const enabled = (key) => config?.[key] !== false

  const listRunning = {
    name: 'list_running_sessions',
    description: 'List the sessions running a turn right now, as workspace / session title.',
    parameters: noParameters,
    output: textOutput,
    presentCall: () =>
      present('List running sessions', 'read', 'Sessions with a turn in progress right now.'),
    async execute(_args, exec) {
      if (!enabled('listSessionsEnabled')) {
        throw new Error('list_running_sessions is switched off in Settings → Mini Kit.')
      }
      exec?.signal?.throwIfAborted?.()
      const rows = index.runningUserRows()
      if (rows.length === 0) return 'No session is running a turn right now.'
      return `${rows.length} running session(s):\n${rows.map((row) => `- ${formatRow(row)}`).join('\n')}`
    },
  }

  const restart = {
    name: 'restart_dsh',
    description: 'Restart the DSH app; the sessions running now continue after it reopens.',
    parameters: noParameters,
    output: textOutput,
    presentCall: () =>
      present(
        'Restart DSH',
        'execute',
        'The app closes and reopens; the sessions running now continue afterwards.',
      ),
    async execute(_args, exec) {
      if (!enabled('restartEnabled')) {
        throw new Error('restart_dsh is switched off in Settings → Mini Kit.')
      }
      const result = await restarter.restart({ callerSessionId: exec?.agent?.id ?? null })
      return result.message
    },
  }

  const registry = createVisibilityRegistry([listRunning, restart])

  /** @returns {string[]} the tools one Agent may see right now */
  function visibleNames() {
    const names = []
    if (enabled('listSessionsEnabled')) names.push(listRunning.name)
    if (enabled('restartEnabled')) names.push(restart.name)
    return names
  }

  /** Re-read the switches for every Agent that already exists. */
  function syncAll() {
    let agents = []
    try {
      agents = ctx.agents?.list?.() ?? []
    } catch {
      agents = []
    }
    for (const agent of agents) registry.set(agent, visibleNames())
  }

  const disposers = [
    ctx.tools.include(registry),
    ctx.on('agent/created', ({ agent }) => {
      if (agent !== undefined && agent !== null) registry.set(agent, visibleNames())
    }),
    ctx.on('loader/volatile-update', syncAll),
  ]
  syncAll()

  return () => {
    for (const disposer of disposers.reverse()) {
      try {
        disposer()
      } catch {
        // A registration already torn down by its fiber is not an error here.
      }
    }
  }
}
