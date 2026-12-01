/**
 * The slash command.
 *
 * `/restart` is the human entry point and shares every mechanism with the
 * `restart_dsh` tool; the only difference is the caller. A command is submitted
 * from the composer rather than from inside a turn, so nothing here is
 * mid-execution: every running Session — including the one the command was typed
 * in — can be settled immediately instead of waiting for its turn to end.
 *
 * @module dsh-mini-kit/commands
 */

import { formatRow } from './sessions.js'

/** Command name without the leading slash. */
export const RESTART_COMMAND = 'restart'

/**
 * @param {object} ctx host context
 * @param {object} deps
 * @param {ReturnType<import('./restart.js').createRestarter>} deps.restarter
 * @param {any} [deps.config] live config; `restartEnabled: false` withdraws the command
 * @returns {() => void} disposer for the registration
 */
export function registerCommands(ctx, { restarter, config }) {
  // A command has no `when` hook, so the switch is enforced in the handler: the
  // command stays discoverable but refuses politely while it is off. Removing it
  // from the composer directory would mean re-registering on every toggle, and
  // the composer polls that directory per keystroke, not per Settings change.
  const registered = ctx.commands.register({
    name: RESTART_COMMAND,
    description: 'Restart DSH and continue the sessions that were running',
    async handler() {
      if (config?.restartEnabled === false) {
        return { kind: 'error', text: 'Restart is switched off in Settings → Mini Kit.' }
      }
      const result = await restarter.restart({ callerSessionId: null })
      if (!result.ok) return { kind: 'error', text: result.message }
      if (result.rows.length === 0) {
        return { kind: 'success', text: 'Restarting DSH now. No session was running, so nothing will resume.' }
      }
      const lines = result.rows.map((row) => `- ${formatRow(row)}`).join('\n')
      const unsettled =
        result.unsettled.length === 0 ? '' : `\n${result.unsettled.length} session(s) did not stop in time.`
      return {
        kind: 'success',
        text: `Restarting DSH now. These sessions will continue after it reopens:\n${lines}${unsettled}`,
      }
    },
  })
  return registered
}
