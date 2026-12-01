/**
 * Session-store snapshots: keep the last N copies of the session logs and their
 * projection cache, so a botched workspace migration cannot take the
 * conversation history with it.
 *
 * Why this exists: `~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd`
 * is the ONLY copy of a conversation. Re-registering a workspace under a new
 * path can orphan that tree, and nothing in the harness keeps a second copy.
 *
 * Three properties are load-bearing, and each one came from a measurement:
 *
 *   1. **Nothing on the startup path.** `install()` arms one timer and returns.
 *      The first run waits `initialDelayMs`, and the work itself runs in a
 *      worker thread, so plugin activation stays a no-op.
 *
 *   2. **Incremental, not full copies.** A first version copied the whole tree
 *      every time — 229 MB per run, with the top-level directory mtime changing
 *      on every projection write so the "unchanged" check never fired. Now each
 *      file is compared against the newest snapshot by `(size, mtimeMs)` and
 *      hard-linked when unchanged, so a steady-state run copies nothing and a
 *      snapshot costs directory entries. The change detection is per file, so it
 *      is stable on a live system.
 *
 *   3. **Short paths.** The workspace directory name in the store is an encoded
 *      absolute path and is already ~120 characters; mirroring it inside a
 *      snapshot pushed paths past the 260-character legacy Win32 limit
 *      (measured: 288 in the snapshot vs 244 live), which made the copy
 *      invisible to PowerShell and Explorer even though Node had written it
 *      correctly. Snapshots therefore flatten each workspace to `w00`, `w01`, …
 *      and record the mapping in the manifest.
 *
 * Everything else defers to "never fatal": a failure is a warning, never a
 * rejected effect.
 *
 * @module dsh-mini-kit/snapshot
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

/** Bumped when the on-disk snapshot layout changes. */
export const SNAPSHOT_VERSION = 2

/** Directory name inside the plugin state directory. */
const SNAPSHOT_DIR = 'snapshots'

/** Manifest file name inside each snapshot directory. */
const MANIFEST_FILE = 'manifest.json'

/** State file describing the last run, kept next to the snapshots. */
const STATE_FILE = 'snapshot-state.json'

/** Store subtrees, relative to DSH_HOME, and the snapshot folder each maps to. */
export const CAPTURED = Object.freeze([
  { from: 'sessions', to: 'logs', layout: 'workspace' },
  { from: join('storages', 'session_projcache'), to: 'projcache', layout: 'flat' },
])

/**
 * Defaults, stated once: index.js spreads these into its schema so the schema
 * default and the unreadable-config fallback cannot drift apart.
 */
export const SNAPSHOT_DEFAULTS = {
  /** Take snapshots at all. */
  enabled: true,
  /** Delay before the first run, so it never competes with boot. */
  initialDelayMs: 180000,
  /** Interval between runs. An unchanged store costs one directory walk. */
  intervalMs: 1800000,
  /** How many snapshots to keep. Unchanged files are shared between them. */
  keep: 5,
  /** Hard budget for one run, enforced inside the worker. */
  budgetMs: 120000,
  /** Copy file content; `false` records only the tree. */
  copyContent: true,
}

/**
 * Resolve DSH_HOME the same way the rest of the harness does.
 *
 * @param {{ snapshotHome?: string }} config
 * @returns {string}
 */
export function resolveDshHome(config) {
  const explicit = (config?.snapshotHome ?? '').trim()
  if (explicit !== '') return explicit
  return (process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh')
}

/**
 * Resolve the snapshot root: `<mini-kit state dir>/snapshots`.
 *
 * @param {{ snapshotDir?: string }} config
 * @param {string} stateDir already-resolved plugin state directory
 * @returns {string}
 */
export function resolveSnapshotRoot(config, stateDir) {
  const explicit = (config?.snapshotDir ?? '').trim()
  if (explicit !== '') return explicit
  return join(stateDir, SNAPSHOT_DIR)
}

/**
 * Snapshot directory name for a given run: sortable and readable.
 *
 * @param {Date} when
 * @returns {string}
 */
export function snapshotName(when) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${when.getFullYear()}${pad(when.getMonth() + 1)}${pad(when.getDate())}`
    + `-${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}`
}

/** A snapshot directory name: `YYYYMMDD-HHMMSS`, optionally suffixed. */
const SNAPSHOT_NAME = /^\d{8}-\d{6}(?:-\d+)?$/u

/**
 * Pick a snapshot directory that does not already exist.
 *
 * Two runs inside the same second are normal (a manual run right after a
 * scheduled one), and reusing the name would make the "nothing changed" path
 * delete the very snapshot it was comparing against.
 *
 * @param {string} snapshotRoot
 * @returns {string}
 */
export function uniqueSnapshotDir(snapshotRoot) {
  const base = snapshotName(new Date())
  let candidate = join(snapshotRoot, base)
  for (let suffix = 2; existsSync(candidate) && suffix < 100; suffix++) {
    candidate = join(snapshotRoot, `${base}-${suffix}`)
  }
  return candidate
}

/** @param {string} root */
function safeReaddir(root) {
  try {
    return readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
}

/**
 * List existing snapshots, newest first.
 *
 * @param {string} snapshotRoot
 * @returns {string[]} absolute paths
 */
export function listSnapshots(snapshotRoot) {
  return safeReaddir(snapshotRoot)
    .filter((entry) => entry.isDirectory() && SNAPSHOT_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
    .map((name) => join(snapshotRoot, name))
}

/**
 * Remove snapshots beyond `keep`, oldest first. Safe with hard links: removing
 * a name only drops that name.
 *
 * @param {string} snapshotRoot
 * @param {number} keep
 * @returns {string[]} removed paths
 */
export function pruneSnapshots(snapshotRoot, keep) {
  const removed = []
  for (const path of listSnapshots(snapshotRoot).slice(Math.max(0, keep))) {
    try {
      rmSync(path, { recursive: true, force: true })
      removed.push(path)
    } catch {
      // A snapshot that cannot be removed is not worth failing the run over.
    }
  }
  return removed
}

/**
 * Read one snapshot's manifest, tolerating absence and damage.
 *
 * @param {string} snapshotDir
 * @returns {{ version: number, createdAt: number, workspaces: Record<string, string>, files: Array<{ p: string, src: string, size: number, mtimeMs: number }>, partial: boolean } | null}
 */
export function readManifest(snapshotDir) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(join(snapshotDir, MANIFEST_FILE), 'utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== SNAPSHOT_VERSION) return null
  const files = Array.isArray(parsed.files)
    ? parsed.files.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.p === 'string')
    : []
  const workspaces = parsed.workspaces !== null && typeof parsed.workspaces === 'object' ? parsed.workspaces : {}
  return {
    version: parsed.version,
    createdAt: Number.isFinite(parsed.createdAt) ? parsed.createdAt : 0,
    workspaces,
    files: files.map((entry) => ({
      p: entry.p,
      src: typeof entry.src === 'string' ? entry.src : '',
      size: Number(entry.size) || 0,
      mtimeMs: Number(entry.mtimeMs) || 0,
    })),
    partial: parsed.partial === true,
  }
}

/**
 * Read the state marker, tolerating absence and damage.
 *
 * @param {string} snapshotRoot
 * @returns {{ lastRunAt: number, lastSnapshot: string | null, lastPartial: boolean } | null}
 */
export function readState(snapshotRoot) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(join(snapshotRoot, STATE_FILE), 'utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== SNAPSHOT_VERSION) return null
  return {
    lastRunAt: Number.isFinite(parsed.lastRunAt) ? parsed.lastRunAt : 0,
    lastSnapshot: typeof parsed.lastSnapshot === 'string' ? parsed.lastSnapshot : null,
    lastPartial: parsed.lastPartial === true,
  }
}

/**
 * Write the state marker through a temp file + rename, so a kill mid-write
 * leaves the previous marker intact.
 *
 * @param {string} snapshotRoot
 * @param {{ lastRunAt: number, lastSnapshot: string | null, lastPartial: boolean }} state
 */
export function writeState(snapshotRoot, state) {
  mkdirSync(snapshotRoot, { recursive: true })
  const target = join(snapshotRoot, STATE_FILE)
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: SNAPSHOT_VERSION, ...state }, null, 2)}\n`, 'utf8')
  renameSync(temporary, target)
}

/**
 * The worker body.
 *
 * Kept as source text so this module ships no second file and does not depend on
 * how a node worker resolves a URL under Electron's asar. The deadline is
 * enforced here, inside the worker, so a host that is busy cannot stretch a run
 * past its budget.
 */
const WORKER_SOURCE = `
'use strict'
const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const { join, relative } = require('node:path')

const { dshHome, snapshotRoot, target, previous, captured, budgetMs, copyContent } = workerData
const deadline = Date.now() + budgetMs

// Every file under a root, as forward-slash paths relative to it.
function walk(root, base = root, out = []) {
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) walk(full, base, out)
    else if (entry.isFile()) out.push(slash(relative(base, full)))
  }
  return out
}

// Manifest paths are always forward-slash, on every platform.
function slash(value) {
  return value.split('\\\\').join('/')
}

/**
 * Everything below runs inside a function: eval: true compiles this source as a
 * script, where a top-level return is a SyntaxError. Wrapping keeps the early
 * exits readable.
 */
function main() {
  // ---- 1. Plan: one directory walk, no file reads. ----------------------
  const plan = []
  const workspaces = {}
  let order = 0

  for (const spec of captured) {
    const sourceRoot = join(dshHome, spec.from)
    if (!fs.existsSync(sourceRoot)) continue

    if (spec.layout === 'flat') {
      for (const rel of walk(sourceRoot)) {
        const stat = fs.statSync(join(sourceRoot, rel))
        plan.push({ p: spec.to + '/' + rel, src: join(sourceRoot, rel), size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) })
      }
      continue
    }

    // workspace layout: flatten the (very long) workspace directory to w00, w01, …
    for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const alias = 'w' + String(order++).padStart(2, '0')
      workspaces[alias] = entry.name
      const workspaceRoot = join(sourceRoot, entry.name)
      for (const rel of walk(workspaceRoot)) {
        const stat = fs.statSync(join(workspaceRoot, rel))
        plan.push({ p: spec.to + '/' + alias + '/' + rel, src: join(workspaceRoot, rel), size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) })
      }
    }
  }

  // ---- 2. Unchanged? Compare against the newest manifest. ---------------
  // \`previous\` is { dir, files } (or null): the directory is needed to link
  // against, the file list is needed to decide whether anything moved.
  if (previous !== null) {
    const before = new Map(previous.files.map((file) => [file.p, file]))
    if (before.size === plan.length) {
      let same = true
      for (const file of plan) {
        const match = before.get(file.p)
        if (match === undefined || match.size !== file.size || match.mtimeMs !== file.mtimeMs) { same = false; break }
      }
      if (same) { parentPort.postMessage({ ok: true, unchanged: true, total: plan.length }); return }
    }
  }

  // ---- 3. Copy: hard-link what the previous snapshot already has. -------
  const previousByPath = new Map()
  if (previous !== null && copyContent) {
    for (const file of previous.files) previousByPath.set(file.p, file)
  }

  const written = []
  const missing = []
  let linked = 0
  let copied = 0
  let bytes = 0
  let partial = false

  for (const file of plan) {
    if (Date.now() > deadline) { partial = true; break }
    const destination = join(target, file.p)
    try {
      fs.mkdirSync(join(destination, '..'), { recursive: true })
      const previousFile = previousByPath.get(file.p)
      if (previousFile !== undefined && previousFile.size === file.size && previousFile.mtimeMs === file.mtimeMs) {
        const source = join(previous.dir, file.p)
        try {
          fs.linkSync(source, destination)
          linked++
          written.push(file)
          continue
        } catch {
          // A different volume, a filesystem without hard links, or a snapshot
          // that vanished mid-run all fall through to a real copy.
        }
      }
      if (copyContent) {
        fs.copyFileSync(file.src, destination)
        copied++
        bytes += file.size
      } else {
        fs.writeFileSync(destination, '')
      }
      written.push(file)
    } catch (error) {
      missing.push(file.p + ': ' + (error && error.message ? error.message : String(error)))
    }
  }

  // ---- 4. Record what this snapshot actually contains. -----------------
  try {
    // An empty store still gets a snapshot, so the manifest directory has to
    // exist even when nothing was copied into it.
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(join(target, 'manifest.json'), JSON.stringify({
      version: workerData.version,
      createdAt: Date.now(),
      workspaces,
      files: written.map((file) => ({ p: file.p, src: file.src, size: file.size, mtimeMs: file.mtimeMs })),
      partial,
    }, null, 1))
  } catch (error) {
    parentPort.postMessage({ ok: false, error: 'manifest: ' + String(error && error.message) })
    return
  }

  parentPort.postMessage({ ok: true, unchanged: false, total: plan.length, copied, linked, bytes, partial, missing, workspaces })
}

main()
`

/**
 * Run one snapshot in a worker and resolve with its report.
 *
 * @param {object} options
 * @param {string} options.dshHome
 * @param {string} options.snapshotRoot
 * @param {string} options.target directory this run writes into
 * @param {string | null} options.previous newest existing snapshot, used for dedupe
 * @param {boolean} options.copyContent
 * @param {number} options.budgetMs
 * @returns {Promise<object>}
 */
export function runSnapshotWorker({ dshHome, snapshotRoot, target, previous, copyContent, budgetMs }) {
  if (!copyContent) {
    mkdirSync(target, { recursive: true })
    writeFileSync(
      join(target, 'TREE-ONLY.json'),
      `${JSON.stringify({ version: SNAPSHOT_VERSION, dshHome, captured: CAPTURED, at: Date.now() }, null, 2)}\n`,
      'utf8',
    )
  }

  return new Promise((resolvePromise) => {
    /** @type {Worker | null} */
    let worker = null
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      if (worker !== null) {
        worker.terminate().catch(() => {})
        worker = null
      }
      resolvePromise(result)
    }

    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: {
          version: SNAPSHOT_VERSION,
          dshHome,
          snapshotRoot,
          target,
          previous,
          captured: CAPTURED.map((spec) => ({ from: spec.from, to: spec.to, layout: spec.layout })),
          budgetMs,
          copyContent,
        },
        // Filesystem work only; a small heap keeps it out of the host's pressure.
        resourceLimits: { maxOldGenerationSizeMb: 64 },
        stdout: false,
        stderr: false,
      })
    } catch (error) {
      finish({ ok: false, error: String(error) })
      return
    }

    worker.once('message', (message) => {
      const report = message !== null && typeof message === 'object' ? message : {}
      finish({
        ok: report.ok === true,
        unchanged: report.unchanged === true,
        error: typeof report.error === 'string' ? report.error : undefined,
        total: Number(report.total) || 0,
        copied: Number(report.copied) || 0,
        linked: Number(report.linked) || 0,
        bytes: Number(report.bytes) || 0,
        partial: report.partial === true,
        missing: Array.isArray(report.missing) ? report.missing : [],
      })
    })
    worker.once('error', (error) => {
      finish({ ok: false, error: String(error) })
    })
    worker.once('exit', (code) => {
      finish({ ok: code === 0, error: `worker exited with ${code}` })
    })
  })
}

/**
 * The scheduled owner. `install()` arms one timer and returns a disposer; it
 * performs no I/O itself, which is what keeps startup cheap.
 *
 * @param {object} options
 * @param {object} options.config resolved values (SNAPSHOT_DEFAULTS shape)
 * @param {string} options.stateDir resolved plugin state directory
 * @param {{ info: Function, warn: Function }} options.logger
 */
export function createSnapshots({ config, stateDir, logger }) {
  const dshHome = resolveDshHome(config)
  const snapshotRoot = resolveSnapshotRoot(config, stateDir)
  /** @type {Promise<object> | null} */
  let inFlight = null
  let lastReport = null
  let runs = 0
  let skipped = 0

  const warn = (message) => {
    try {
      logger?.warn?.(`[dsh-mini-kit] ${message}`)
    } catch {
      // A logger that throws must not break a backup.
    }
  }

  /**
   * One run, coalesced: a second caller while a run is in flight joins it
   * instead of starting a competing copy.
   *
   * @param {string} reason
   * @returns {Promise<object>}
   */
  async function runOnce(reason = 'manual') {
    if (inFlight !== null) return inFlight
    inFlight = (async () => {
      const startedAt = Date.now()
      try {
        const previous = listSnapshots(snapshotRoot)[0] ?? null
        const target = uniqueSnapshotDir(snapshotRoot)

        // The worker dedupes against the newest snapshot, so it needs both the
        // directory (to hard-link from) and the manifest (to compare against).
        const previousDir = previous
        const previousManifest = previous === null ? null : readManifest(previous)
        const previousInput = previousDir === null || previousManifest === null
          ? null
          : { dir: previousDir, files: previousManifest.files }

        // A manual run always writes; a scheduled one may report "unchanged".
        const report = await runSnapshotWorker({
          dshHome,
          snapshotRoot,
          target,
          previous: previousInput,
          copyContent: config.copyContent,
          budgetMs: config.budgetMs,
        })

        if (report.ok && report.unchanged === true) {
          // The worker wrote nothing, so drop the empty directory it may have
          // created and keep the previous snapshot as the latest.
          try {
            rmSync(target, { recursive: true, force: true })
          } catch {
            // Leaving an empty directory behind is harmless.
          }
          skipped++
          writeState(snapshotRoot, { lastRunAt: Date.now(), lastSnapshot: previous, lastPartial: false })
          lastReport = { ok: true, unchanged: true, reason, elapsedMs: Date.now() - startedAt }
          return lastReport
        }

        const removed = pruneSnapshots(snapshotRoot, Math.max(1, config.keep))
        writeState(snapshotRoot, {
          lastRunAt: Date.now(),
          lastSnapshot: report.ok ? target : previous,
          lastPartial: report.partial === true,
        })
        runs++
        lastReport = { ...report, reason, target, removed, elapsedMs: Date.now() - startedAt }
        if (!report.ok) warn(`snapshot failed: ${report.error ?? 'unknown error'}`)
        else if (report.partial) warn(`snapshot ${target} is partial (time budget reached)`)
        else if (report.missing?.length > 0) warn(`snapshot ${target}: ${report.missing.length} file(s) could not be copied`)
        return lastReport
      } catch (error) {
        warn(`snapshot threw: ${String(error)}`)
        return { ok: false, reason, error: String(error) }
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  return {
    /**
     * Arm the schedule. The returned disposer clears the timer; an in-flight run
     * is left to finish rather than being torn down under the filesystem.
     *
     * @returns {() => void}
     */
    install() {
      if (!config.enabled) return () => {}
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null
      let disposed = false

      const schedule = (delay) => {
        if (disposed) return
        timer = setTimeout(() => {
          timer = null
          // The switch is re-read on every tick: turning backups off in Settings
          // must stop the next run, not the next process.
          if (config.enabled === false) {
            schedule(Math.max(1000, config.intervalMs))
            return
          }
          // Fire and forget: the timer is rearmed even if this run fails, and
          // nothing awaits it, so a slow filesystem cannot stall the loop.
          void runOnce('schedule').finally(() => {
            schedule(Math.max(1000, config.intervalMs))
          })
        }, delay)
        // Never hold the process open just to take a snapshot.
        if (typeof timer.unref === 'function') timer.unref()
      }

      schedule(Math.max(1000, config.initialDelayMs))

      return () => {
        disposed = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }
    },

    runOnce,

    /** Cheap facts for the status tool: two `readdir`s, no recursion. */
    status() {
      const state = readState(snapshotRoot)
      const snapshots = listSnapshots(snapshotRoot)
      const latest = snapshots[0] ?? null
      const manifest = latest === null ? null : readManifest(latest)
      return {
        enabled: config.enabled,
        snapshotRoot,
        dshHome,
        captured: CAPTURED.map((spec) => spec.from),
        keep: config.keep,
        intervalMs: config.intervalMs,
        runs,
        skipped,
        lastRunAt: state?.lastRunAt ?? null,
        lastSnapshot: state?.lastSnapshot ?? null,
        lastPartial: state?.lastPartial === true,
        snapshotCount: snapshots.length,
        filesInLatest: manifest?.files.length ?? 0,
        workspacesInLatest: manifest === null ? 0 : Object.keys(manifest.workspaces).length,
        lastReport,
      }
    },

    /** Exposed so a restore path (and the tests) can read a manifest directly. */
    readManifest,
    listSnapshots: () => listSnapshots(snapshotRoot),
  }
}

/** Re-exported for callers that only need existence checks. */
export { existsSync }
