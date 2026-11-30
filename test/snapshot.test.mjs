/**
 * The snapshot module, driven end to end against a throwaway DSH home.
 *
 * The three properties worth locking down, because each was a measured failure
 * of an earlier design: a second run must not re-copy bytes, snapshot paths must
 * stay short even when the store's own names are long, and a restore must be
 * able to map the flattened layout back to real workspace directories.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CAPTURED,
  SNAPSHOT_DEFAULTS,
  createSnapshots,
  listSnapshots,
  pruneSnapshots,
  readManifest,
  readState,
  resolveDshHome,
  resolveSnapshotRoot,
  snapshotName,
  writeState,
} from '../lib/snapshot.js'

/** @returns {string} */
function scratch(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

/**
 * A very long, encoded-looking workspace name: the real store's names are
 * escaped absolute paths of this shape, and the first snapshot design pushed
 * paths past MAX_PATH because of it.
 */
const LONG_WORKSPACE = '--C-Users-Vxiao-OneDrive~0020-~0020Ckarefulon--------~0020~0020Careful~0020S.~0020~0020--------Careful~0020S-Program-Github-dzhz--'

/**
 * @param {string} root
 * @param {string} [workspace]
 */
function seedHome(root, workspace = LONG_WORKSPACE) {
  const sessionDir = join(root, 'sessions', workspace, 'session-abc')
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(join(sessionDir, 'session.v4.jsonl.zstd'), 'pretend-zstd\n')
  const cacheDir = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, 'session-abc.json'), '{"version":7}\n')
  return root
}

test('resolveDshHome prefers the explicit override, then DSH_HOME, then ~/.dsh', () => {
  const before = process.env.DSH_HOME
  try {
    assert.equal(resolveDshHome({ snapshotHome: ' C:\\explicit ' }), 'C:\\explicit')
    process.env.DSH_HOME = 'C:\\fromEnv'
    assert.equal(resolveDshHome({}), 'C:\\fromEnv')
    delete process.env.DSH_HOME
    assert.match(resolveDshHome({}), /\.dsh$/u)
  } finally {
    if (before === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = before
  }
})

test('resolveSnapshotRoot defaults under the plugin state directory', () => {
  assert.equal(resolveSnapshotRoot({}, 'C:\\state'), join('C:\\state', 'snapshots'))
  assert.equal(resolveSnapshotRoot({ snapshotDir: 'D:\\backups' }, 'C:\\state'), 'D:\\backups')
})

test('state survives a round trip and rejects a foreign version', () => {
  const root = scratch('dsh-mini-kit-state-')
  writeState(root, { lastRunAt: 42, lastSnapshot: 'x', lastPartial: true })
  const state = readState(root)
  assert.equal(state.lastRunAt, 42)
  assert.equal(state.lastSnapshot, 'x')
  assert.equal(state.lastPartial, true)

  writeFileSync(join(root, 'snapshot-state.json'), '{"version":99,"lastRunAt":1}\n')
  assert.equal(readState(root), null)
})

test('pruneSnapshots keeps the newest N and listSnapshots sorts newest first', () => {
  const root = scratch('dsh-mini-kit-prune-')
  for (const name of ['20260101-000000', '20260102-000000', '20260103-000000']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  // A non-snapshot entry must be left alone.
  mkdirSync(join(root, 'not-a-snapshot'))
  assert.deepEqual(listSnapshots(root).map((path) => path.split(/[\\/]/u).pop()), [
    '20260103-000000',
    '20260102-000000',
    '20260101-000000',
  ])
  assert.equal(pruneSnapshots(root, 2).length, 1)
  assert.equal(existsSync(join(root, '20260101-000000')), false)
  assert.equal(existsSync(join(root, 'not-a-snapshot')), true)
})

test('snapshotName is sortable and zero padded', () => {
  assert.equal(snapshotName(new Date(2026, 0, 2, 3, 4, 5)), '20260102-030405')
})

test('a run flattens long workspace names so snapshot paths stay short', async () => {
  const home = seedHome(scratch('dsh-mini-kit-flat-'))
  const stateDir = scratch('dsh-mini-kit-flat-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home },
    stateDir,
    logger: { info() {}, warn() {} },
  })

  const report = await snapshots.runOnce('test')
  assert.equal(report.ok, true)
  // Both captured subtrees contribute one file each.
  assert.equal(report.copied, 2)
  // The long name is gone from every path inside the snapshot.
  const deep = join(report.target, 'logs', 'w00', 'session-abc', 'session.v4.jsonl.zstd')
  assert.equal(existsSync(deep), true)
  assert.equal(readFileSync(deep, 'utf8'), 'pretend-zstd\n')
  assert.equal(deep.includes(LONG_WORKSPACE), false)

  // …and the manifest records how to get back to the real directory.
  const manifest = readManifest(report.target)
  assert.equal(manifest.workspaces.w00, LONG_WORKSPACE)
  assert.deepEqual(manifest.files.map((file) => file.p).sort(), [
    'logs/w00/session-abc/session.v4.jsonl.zstd',
    'projcache/sessions/session-abc.json',
  ])
})

test('a second unchanged run copies nothing and keeps one snapshot', async () => {
  const home = seedHome(scratch('dsh-mini-kit-inc-'))
  const stateDir = scratch('dsh-mini-kit-inc-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home },
    stateDir,
    logger: { info() {}, warn() {} },
  })

  const first = await snapshots.runOnce('test')
  assert.equal(first.copied, 2)

  const second = await snapshots.runOnce('schedule')
  assert.equal(second.unchanged, true)
  assert.equal(listSnapshots(join(stateDir, 'snapshots')).length, 1)

  const status = snapshots.status()
  assert.equal(status.runs, 1)
  assert.equal(status.skipped, 1)
  assert.equal(status.snapshotCount, 1)
  assert.equal(status.filesInLatest, 2)
  assert.equal(status.workspacesInLatest, 1)
})

test('an unchanged file in a new snapshot is shared, not re-copied', async () => {
  const home = seedHome(scratch('dsh-mini-kit-share-'))
  const stateDir = scratch('dsh-mini-kit-share-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home },
    stateDir,
    logger: { info() {}, warn() {} },
  })

  const first = await snapshots.runOnce('test')
  // Rewriting the log makes the store differ, but the projection cache does not.
  writeFileSync(join(home, 'sessions', LONG_WORKSPACE, 'session-abc', 'session.v4.jsonl.zstd'), 'grown\n')

  const second = await snapshots.runOnce('test')
  assert.equal(second.ok, true)
  assert.equal(second.unchanged, false)
  assert.equal(second.copied, 1, 'only the changed file should be copied')
  assert.equal(second.linked, 1, 'the untouched file should be hard-linked')

  // Both snapshots still read the right bytes.
  assert.equal(readFileSync(join(second.target, 'logs', 'w00', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'grown\n')
  assert.equal(readFileSync(join(first.target, 'logs', 'w00', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'pretend-zstd\n')

  // Pruning the older snapshot must not disturb the newer one, which is the
  // real risk of hard links.
  pruneSnapshots(join(stateDir, 'snapshots'), 1)
  assert.equal(readFileSync(join(second.target, 'projcache', 'sessions', 'session-abc.json'), 'utf8'), '{"version":7}\n')
})

test('copyContent false records the tree without duplicating bytes', async () => {
  const home = seedHome(scratch('dsh-mini-kit-tree-'))
  const stateDir = scratch('dsh-mini-kit-tree-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home, copyContent: false },
    stateDir,
    logger: { info() {}, warn() {} },
  })
  const report = await snapshots.runOnce('test')
  assert.equal(report.ok, true)
  assert.equal(existsSync(join(report.target, 'TREE-ONLY.json')), true)
  assert.equal(statSync(join(report.target, 'TREE-ONLY.json')).size > 0, true)
})

test('install arms a timer without touching the filesystem', () => {
  const home = seedHome(scratch('dsh-mini-kit-arm-'))
  const stateDir = scratch('dsh-mini-kit-arm-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home, initialDelayMs: 60000 },
    stateDir,
    logger: { info() {}, warn() {} },
  })
  const dispose = snapshots.install()
  assert.equal(existsSync(join(stateDir, 'snapshots')), false)
  dispose()
})

test('a disabled schedule installs nothing', () => {
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, enabled: false },
    stateDir: scratch('dsh-mini-kit-off-'),
    logger: { info() {}, warn() {} },
  })
  snapshots.install()()
  assert.equal(snapshots.status().snapshotCount, 0)
})

test('a missing store does not throw; it records an empty snapshot', async () => {
  const home = scratch('dsh-mini-kit-missing-')
  const stateDir = scratch('dsh-mini-kit-missing-state-')
  const snapshots = createSnapshots({
    config: { ...SNAPSHOT_DEFAULTS, snapshotHome: home },
    stateDir,
    logger: { info() {}, warn() {} },
  })
  const report = await snapshots.runOnce('test')
  assert.equal(report.ok, true)
  assert.equal(readManifest(report.target).files.length, 0)
  // Every captured subtree is still declared, so a later restore knows what to expect.
  assert.equal(CAPTURED.length, 2)
})
