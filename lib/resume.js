/**
 * The other half of a restart: picking the interrupted Sessions back up.
 *
 * This runs in a *fresh* Host process, so everything it needs has to come from
 * the marker file — it cannot remember what the previous generation was doing.
 *
 * Two rules shape it:
 *
 *   - **Claim before acting.** The marker is renamed at the start, so a resume
 *     that fails cannot make the next launch restart itself again. One bad
 *     Session costs one missing prompt, never a boot loop.
 *   - **Wait for a Host that can answer.** A plugin activates long before the
 *     rest of the tree is ready, so resuming is deferred and retried rather than
 *     attempted once against a controller that is still wiring itself up.
 *
 * @module dsh-mini-kit/resume
 */

/** @param {number} ms */
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

import { randomUUID } from 'node:crypto'

/**
 * Build a durable user message.
 *
 * The session log validates every stored message: a user message needs an
 * `id` and a `role`, and a payload without them is persisted verbatim and
 * then rejected on the next history load. The host's own `createUserMessage()`
 * adds exactly these two fields, so this mirrors it without taking a
 * dependency on a host package.
 *
 * @param {{ content: unknown[], source: { kind: string } }} input
 * @returns {{ content: unknown[], source: { kind: string }, role: 'user', id: string }}
 */
function createUserMessage(input) {
  return { ...input, role: 'user', id: randomUUID() }
}

/**
 * @param {object} deps
 * @param {object} deps.ctx host context
 * @param {any} deps.config resolved plugin config
 * @param {ReturnType<import('./marker.js').createMarker>} deps.marker
 * @param {ReturnType<import('./sessions.js').createSessionIndex>} deps.index
 * @param {{ info?: Function, warn?: Function }} [deps.logger]
 */
export function createResumer({ ctx, config, marker, index, logger }) {
  const log = {
    /** @param {...unknown} parts */
    info(...parts) {
      try {
        logger?.info?.(...parts)
      } catch {
        // Logging is never the point.
      }
    },
    /** @param {...unknown} parts */
    warn(...parts) {
      try {
        logger?.warn?.(...parts)
      } catch {
        // See above.
      }
    },
  }

  /**
   * Resolve a Session to a live Agent, retrying while the Host finishes booting.
   *
   * @param {string} sessionId
   * @param {number} attempts
   * @returns {Promise<any | null>}
   */
  async function resolve(sessionId, attempts = 5) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const live = index.agentOf(sessionId)
      if (live !== undefined) return live
      const controller = index.service('sessionController')
      if (controller?.resolveAgent !== undefined) {
        try {
          const result = await controller.resolveAgent(sessionId)
          if (result?.agent !== undefined) return result.agent
          const code = result?.error?.code
          // `session/agent-busy` means the browser half resumed it first, which is
          // a success from here; anything else may be a controller that is not
          // ready yet, so it is worth one more look.
          if (code === 'session/agent-busy') return index.agentOf(sessionId) ?? null
        } catch {
          // Fall through to the retry delay.
        }
      }
      await sleep(1200)
    }
    return index.agentOf(sessionId) ?? null
  }

  /**
   * Hand one Session its continuation prompt.
   *
   * @param {{ id: string, title: string | null, workspace: string | null }} entry
   * @returns {Promise<boolean>}
   */
  async function resumeOne(entry) {
    const agent = await resolve(entry.id)
    if (agent === null) {
      log.warn('resume: session could not be resolved', entry.id)
      return false
    }
    if (typeof agent.followup !== 'function') {
      log.warn('resume: agent cannot accept a follow-up', entry.id)
      return false
    }
    try {
      // A durable user message needs an id and a role; a bare payload here
      // would be persisted without them and fail the session log's own
      // validation on the next history load.
      agent.followup(
        createUserMessage({
          content: [{ type: 'text', text: config.resumePrompt }],
          source: { kind: 'dsh-mini-kit' },
        }),
      )
      log.info('resume: continued', entry.id, entry.title ?? '')
      return true
    } catch (error) {
      log.warn('resume: follow-up rejected', entry.id, error?.message ?? String(error))
      return false
    }
  }

  /**
   * Claim the marker and resume what it names.
   *
   * @returns {Promise<{ resumed: number, skipped: number }>}
   */
  async function resumePending() {
    // Checked here rather than at install time: `autoResume` is a live setting,
    // and a timer armed at boot must respect a switch flipped afterwards.
    if (config.autoResume === false) {
      log.info('resume: switched off, leaving the marker for later')
      return { resumed: 0, skipped: 0 }
    }
    const entry = marker.claim()
    if (entry === null) return { resumed: 0, skipped: 0 }
    if (entry.sessions.length === 0) return { resumed: 0, skipped: 0 }
    log.info('resume: marker claimed', { count: entry.sessions.length, createdAt: entry.createdAt })
    let resumed = 0
    for (const session of entry.sessions) {
      if (await resumeOne(session)) resumed += 1
    }
    log.info('resume: done', { resumed, requested: entry.sessions.length })
    return { resumed, skipped: entry.sessions.length - resumed }
  }

  /**
   * Arm the resume for this process generation.
   *
   * @returns {() => void} disposer that cancels the pending resume
   */
  function install() {
    let cancelled = false
    const timer = setTimeout(() => {
      if (cancelled) return
      resumePending().catch((error) => {
        log.warn('resume: failed', error?.message ?? String(error))
      })
    }, config.resumeDelayMs)
    timer.unref?.()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }

  return { install, resumePending }
}
