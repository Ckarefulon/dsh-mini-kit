/**
 * dsh-mini-kit — host half.
 *
 * A small, open-ended set of controls over DSH itself. Today it carries three,
 * and the package is deliberately organized so more can join without renaming
 * anything around them:
 *
 *   - **`/restart` and the `restart_dsh` tool** end the desktop app and start it
 *     again, then continue the Sessions whose turns were running at that moment.
 *     `restart.js` owns the settling and the handoff, `supervisor.mjs` owns the
 *     part that has to run after this process is gone, and `resume.js` owns the
 *     part that runs in the next process.
 *   - **The `list_running_sessions` tool** reports what is running as
 *     `workspace / session title`, straight from the live Agent registry.
 *   - **Rolling session-store snapshots** (`snapshot.js`) fire on a timer and
 *     keep a manifest-bearing copy of the session log. They are not exposed to
 *     the model: no turn would ever mean "copy the store now", so a tool there
 *     would be prompt weight with no user.
 *   - **Per-Workspace default Agent presets** (`preset-defaults.js`) give a
 *     Workspace its own starting composition, so "new session here" opens with
 *     the Agent that Workspace is for. The mapping is a config field and is
 *     applied on the Host, because a Session can be created with no browser in
 *     the picture at all.
 *
 * The browser half (`client/index.js`) is presentation only: it draws our tool
 * calls as titled rows with an explanation instead of leaving them to the
 * generic card.
 *
 * @module dsh-mini-kit
 */

import z from '@deepseek-ai/schemastery'

import { registerCommands } from './commands.js'
import { createMarker, resolveStateDir } from './marker.js'
import { createPresetDefaults } from './preset-defaults.js'
import { createRestarter, desktopFacts } from './restart.js'
import { createResumer } from './resume.js'
import { createSessionIndex } from './sessions.js'
import { createSnapshots, SNAPSHOT_DEFAULTS } from './snapshot.js'
import { registerTools } from './tools.js'

/** Stable Loader identity; also the patch row id and the state directory name. */
export const name = 'dsh-mini-kit'

/**
 * `tools` and `commands` are what this package publishes; `sessions` and
 * `agents` are how it finds and stops work. `sessionController`,
 * `sessionProjections`, and `workspaceRegistry` are acquired opportunistically
 * instead: they improve a title or a resume, and a profile without them should
 * still get a working restart rather than an inactive plugin.
 */
export const inject = ['tools', 'commands', 'sessions', 'agents']

/**
 * Defaults, stated once.
 *
 * These are the schema's `.default()` arguments *and* the fallback used when a
 * raw config cannot be read, so the two can never drift apart.
 */
export const DEFAULTS = {
  /** Offer the `restart_dsh` tool and the `/restart` command at all. */
  restartEnabled: true,
  /** Offer the `list_running_sessions` tool at all. */
  listSessionsEnabled: true,
  /** Continue the Sessions that were running before the restart. */
  autoResume: true,
  /** Prompt handed to each resumed Session. */
  resumePrompt:
    'DSH 刚刚重启，上一轮工作被中断了。请从中断的地方继续；如果其实已经完成，简要总结一下结果即可。',
  /** How long to let the fresh Host finish wiring itself up before resuming. */
  resumeDelayMs: 2500,
  /** Total budget for cancelling the running turns of other Sessions. */
  cancelTimeoutMs: 20000,
  /** Cap on waiting for the calling Session's own turn to close before restarting anyway. */
  quietWaitMs: 60000,
  /** How long the helper asks the app to close before forcing it. */
  gracefulExitMs: 3000,
  /** Delay between handing off and the window disappearing, so the result is visible. */
  relaunchDelayMs: 800,
  /** Override the state directory; empty means `<DSH_HOME>/mini-kit`. */
  stateDir: '',
}

/**
 * Session-store snapshot defaults, spread into `DEFAULTS` so the schema and the
 * unreadable-config fallback cannot drift apart.
 *
 * These live under their own prefix (`snapshot*`) rather than a nested object:
 * the Loader's flat row config is easier to edit and every field keeps the same
 * "absent means default" behaviour as the restart fields.
 */
export const SNAPSHOT_FIELD_DEFAULTS = {
  /** Copy `sessions/` and `storages/session_projcache/` on a timer. */
  snapshotEnabled: SNAPSHOT_DEFAULTS.enabled,
  /** Delay before the first snapshot, so it never competes with boot. */
  snapshotInitialDelayMs: SNAPSHOT_DEFAULTS.initialDelayMs,
  /** Interval between snapshots. */
  snapshotIntervalMs: SNAPSHOT_DEFAULTS.intervalMs,
  /** How many snapshots to keep. */
  snapshotKeep: SNAPSHOT_DEFAULTS.keep,
  /** Hard budget for one snapshot run, enforced inside the worker. */
  snapshotBudgetMs: SNAPSHOT_DEFAULTS.budgetMs,
  /** Copy file content; `false` records only the tree. */
  snapshotCopyContent: SNAPSHOT_DEFAULTS.copyContent,
  /** Override the snapshot root; empty means `<stateDir>/snapshots`. */
  snapshotDir: '',
  /** Override the captured DSH home; empty means `$DSH_HOME` or `~/.dsh`. */
  snapshotHome: '',
  /**
   * Workspace id → Agent preset id, e.g. `{ 'ws-3': 'cordis' }`.
   *
   * Keyed by a dictionary rather than a list of records because the question is
   * always "what is this Workspace's preset", the answer is one short string,
   * and a dictionary makes both the Settings write (`set workspacePresets.<id>`)
   * and the reader a one-step lookup.
   */
  workspacePresets: {},
}

Object.assign(DEFAULTS, SNAPSHOT_FIELD_DEFAULTS)

/**
 * Plugin configuration.
 *
 * Every field is `volatile`, and that is what makes the Settings page work:
 * `dsh-settings` exposes only volatile fields to a live form, and the Loader
 * commits a volatile-only change into the running fiber's references without
 * remounting the plugin. A non-volatile field would still be writable through
 * the patch file, but it would silently demand an app restart — exactly the
 * wrong trade for a switch the user just clicked.
 *
 * The values are therefore read through {@link liveValue} at the moment of use
 * rather than captured once in `apply`.
 */
export const Config = z.object({
  restartEnabled: z.boolean().default(DEFAULTS.restartEnabled).volatile(),
  listSessionsEnabled: z.boolean().default(DEFAULTS.listSessionsEnabled).volatile(),
  autoResume: z.boolean().default(DEFAULTS.autoResume).volatile(),
  resumePrompt: z.string().default(DEFAULTS.resumePrompt).volatile(),
  resumeDelayMs: z.number().default(DEFAULTS.resumeDelayMs).volatile(),
  cancelTimeoutMs: z.number().default(DEFAULTS.cancelTimeoutMs).volatile(),
  quietWaitMs: z.number().default(DEFAULTS.quietWaitMs).volatile(),
  gracefulExitMs: z.number().default(DEFAULTS.gracefulExitMs).volatile(),
  relaunchDelayMs: z.number().default(DEFAULTS.relaunchDelayMs).volatile(),
  stateDir: z.string().default(DEFAULTS.stateDir).volatile(),
  snapshotEnabled: z.boolean().default(DEFAULTS.snapshotEnabled).volatile(),
  snapshotInitialDelayMs: z.number().default(DEFAULTS.snapshotInitialDelayMs).volatile(),
  snapshotIntervalMs: z.number().default(DEFAULTS.snapshotIntervalMs).volatile(),
  snapshotKeep: z.number().default(DEFAULTS.snapshotKeep).volatile(),
  snapshotBudgetMs: z.number().default(DEFAULTS.snapshotBudgetMs).volatile(),
  snapshotCopyContent: z.boolean().default(DEFAULTS.snapshotCopyContent).volatile(),
  snapshotDir: z.string().default(DEFAULTS.snapshotDir).volatile(),
  snapshotHome: z.string().default(DEFAULTS.snapshotHome).volatile(),
  workspacePresets: z.dict(z.string()).default({}).volatile(),
})

/**
 * Read one value out of a possibly-live config object.
 *
 * A volatile field arrives as a reference (`{ get() }`) that the Loader updates
 * in place; an ordinary one arrives as the value itself. Both shapes are
 * accepted so this file keeps working against a plain object in tests.
 *
 * @param {any} value a field of the resolved config
 * @returns {any} its current value
 */
export function liveValue(value) {
  return typeof value?.get === 'function' ? value.get() : value
}

/**
 * A live view over the resolved config.
 *
 * The plugin hands this object to every collaborator instead of the frozen
 * snapshot `readConfig` returns, so a field edited in Settings takes effect on
 * the next use rather than on the next boot.
 *
 * @param {any} resolved the config object the Loader passed to `apply`
 * @returns {any} an object whose fields are always current
 */
export function liveConfig(resolved) {
  return new Proxy({}, {
    get(_target, key) {
      if (typeof key !== 'string') return undefined
      const value = liveValue(resolved?.[key])
      return value === undefined || value === null ? DEFAULTS[key] : value
    },
    has(_target, key) {
      return typeof key === 'string' && key in DEFAULTS
    },
    ownKeys() {
      return Object.keys(DEFAULTS)
    },
    getOwnPropertyDescriptor(_target, key) {
      return typeof key === 'string' && key in DEFAULTS
        ? { configurable: true, enumerable: true, value: liveConfig(resolved)[key] }
        : undefined
    },
  })
}

/**
 * Resolve the live config.
 *
 * A volatile schemastery root exposes `get()`; a plain one is the object itself.
 * Both shapes are accepted, and only keys the schema knows are copied, so an
 * unrelated field in the row cannot leak in.
 *
 * @param {unknown} rawConfig the Loader's config for this row
 * @returns {typeof DEFAULTS}
 */
export function readConfig(rawConfig) {
  const source = typeof (/** @type {any} */ (rawConfig)?.get) === 'function' ? rawConfig.get() : rawConfig
  const record = source !== null && typeof source === 'object' ? source : {}
  /** @type {typeof DEFAULTS} */
  const resolved = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS)) {
    const value = record[key]
    if (value === undefined || value === null) continue
    // @ts-expect-error the key is one of DEFAULTS' own keys by construction.
    resolved[key] = value
  }
  return resolved
}

/**
 * Install the host half.
 *
 * Everything downstream receives the live config view, not a snapshot of it, so
 * a switch flipped in Settings takes effect on the next use. Where a capability
 * is armed once (a timer, a resume timer) the armed callback re-reads the flag
 * before doing anything, which is what makes "off" mean off without a restart.
 *
 * @param {object} ctx host context
 * @param {unknown} rawConfig the Loader's config for this row
 */
export function apply(ctx, rawConfig) {
  const config = liveConfig(rawConfig)
  const marker = createMarker(config)
  const index = createSessionIndex(ctx)
  const restarter = createRestarter({ ctx, config, index, marker })
  const resumer = createResumer({ ctx, config, marker, index, logger: ctx.logger })
  const snapshots = createSnapshots({ config, stateDir: marker.dir, logger: ctx.logger })
  const presetDefaults = createPresetDefaults({ ctx, config, logger: ctx.logger })

  ctx.effect(() => registerTools(ctx, { index, restarter, config }), 'dsh-mini-kit: tools')
  ctx.effect(() => registerCommands(ctx, { restarter, config }), 'dsh-mini-kit: commands')

  // This package ships its own Settings page, so the Host must not also generate
  // a generic form page for the same row — two pages editing one config is two
  // answers to the same question.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  // Both are armed unconditionally and check their own switch when they fire: a
  // Settings toggle must not need a reload, and each costs one timer otherwise.
  ctx.effect(() => resumer.install(), 'dsh-mini-kit: resume')
  ctx.effect(() => snapshots.install(), 'dsh-mini-kit: snapshots')
  ctx.effect(() => presetDefaults.install(), 'dsh-mini-kit: workspace presets')
}

/**
 * Internals exposed for the test suite, which drives the real modules against a
 * fake context instead of re-implementing them.
 */
export const internals = {
  readConfig,
  liveConfig,
  liveValue,
  DEFAULTS,
  Config,
  createMarker,
  createSessionIndex,
  createRestarter,
  createResumer,
  createSnapshots,
  createPresetDefaults,
  registerTools,
  registerCommands,
  resolveStateDir,
  desktopFacts,
}
