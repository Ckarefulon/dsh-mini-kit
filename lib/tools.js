/**
 * The two model-facing tools.
 *
 * Both descriptions are one line on purpose. Each tool answers one question and
 * returns plain text, so nothing else has to be said: no parameter rules (they
 * take none), no output format to learn, and no caveat the model could not read
 * off the result itself.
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
 * @param {object} ctx host context
 * @param {object} deps
 * @param {ReturnType<import('./sessions.js').createSessionIndex>} deps.index
 * @param {ReturnType<import('./restart.js').createRestarter>} deps.restarter
 * @param {ReturnType<import('./snapshot.js').createSnapshots>} deps.snapshots
 * @returns {() => void} disposer for every registration
 */
export function registerTools(ctx, { index, restarter, snapshots }) {
  const listRunning = ctx.tools.register({
    name: 'list_running_sessions',
    description: 'List the sessions running a turn right now, as workspace / session title.',
    parameters: noParameters,
    output: textOutput,
    async execute(_args, exec) {
      exec?.signal?.throwIfAborted?.()
      const rows = index.runningUserRows()
      if (rows.length === 0) return 'No session is running a turn right now.'
      return `${rows.length} running session(s):\n${rows.map((row) => `- ${formatRow(row)}`).join('\n')}`
    },
  })

  const restart = ctx.tools.register({
    name: 'restart_dsh',
    description: 'Restart the DSH app; the sessions running now continue after it reopens.',
    parameters: noParameters,
    output: textOutput,
    async execute(_args, exec) {
      const result = await restarter.restart({ callerSessionId: exec?.agent?.id ?? null })
      return result.message
    },
  })

  /** Read the snapshot schedule's state, or force one run with `run: true`. */
  const backups = ctx.tools.register({
    name: 'session_backups',
    description: 'Report the session-store backup schedule, or run one backup now.',
    parameters: {
      type: 'object',
      properties: {
        run: { type: 'boolean', description: 'Take a backup now instead of only reporting.' },
      },
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args, exec) {
      exec?.signal?.throwIfAborted?.()
      if (snapshots === undefined) return 'Session backups are not available in this host.'
      if (args?.run === true) {
        const report = await snapshots.runOnce('tool')
        if (report.skipped === true) return `No change since the last backup; nothing copied.\nroot: ${snapshots.status().snapshotRoot}`
        if (report.ok !== true) return `Backup failed: ${report.error ?? 'unknown error'}`
        return `Backup written to ${report.target}`
          + `\ncaptured: ${report.copied.join(', ') || '(none)'}`
          + (report.missing.length > 0 ? `\nmissing: ${report.missing.join('; ')}` : '')
          + (report.partial ? '\nNOTE: the run hit its time budget, so the copy is partial.' : '')
      }
      const status = snapshots.status()
      const lines = [
        `enabled: ${status.enabled}`,
        `watching: ${status.captured.join(', ')} under ${status.dshHome}`,
        `snapshots kept: ${status.keep} (currently ${status.snapshots})`,
        `interval: every ${Math.round(status.intervalMs / 60000)} min`,
        `root: ${status.snapshotRoot}`,
        `runs this process: ${status.runs} (skipped as unchanged: ${status.skipped})`,
      ]
      if (status.lastSnapshot !== null) lines.push(`latest: ${status.lastSnapshot}`)
      if (status.lastRunAt !== null) lines.push(`last run: ${new Date(status.lastRunAt).toISOString()}`)
      return lines.join('\n')
    },
  })

  return () => {
    for (const disposer of [restart, listRunning, backups]) {
      try {
        disposer()
      } catch {
        // A registration already torn down by its fiber is not an error here.
      }
    }
  }
}
