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
   * `when` is consulted while each step is being prepared, so the switch in
   * Settings removes a tool from the very next request instead of waiting for a
   * reload. An absent config keeps everything on, which is what the tests and a
   * stripped-down host expect.
   *
   * @param {string} key config field holding the switch
   * @returns {boolean}
   */
  const enabled = (key) => config?.[key] !== false

  const listRunning = ctx.tools.register({
    name: 'list_running_sessions',
    description: 'List the sessions running a turn right now, as workspace / session title.',
    parameters: noParameters,
    output: textOutput,
    presentCall: () =>
      present('List running sessions', 'read', 'Sessions with a turn in progress right now.'),
    async execute(_args, exec) {
      exec?.signal?.throwIfAborted?.()
      const rows = index.runningUserRows()
      if (rows.length === 0) return 'No session is running a turn right now.'
      return `${rows.length} running session(s):\n${rows.map((row) => `- ${formatRow(row)}`).join('\n')}`
    },
  }, { when: () => enabled('listSessionsEnabled') })

  const restart = ctx.tools.register({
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
      const result = await restarter.restart({ callerSessionId: exec?.agent?.id ?? null })
      return result.message
    },
  }, { when: () => enabled('restartEnabled') })

  return () => {
    for (const disposer of [restart, listRunning]) {
      try {
        disposer()
      } catch {
        // A registration already torn down by its fiber is not an error here.
      }
    }
  }
}
