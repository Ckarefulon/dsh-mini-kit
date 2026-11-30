# Mini Kit

Restart DeepSeek Harness and let the sessions that were running carry on, and ask what is running right now.

## What it adds

Two capabilities, both served from the Host process — this package has no browser half.

- **`/restart`** — a slash command in the composer. It cancels the turns that are in flight, records which sessions they belong to, flushes every session to durable storage, restarts the desktop app, and then hands each recorded session a short "continue" in the new process.
- **`restart_dsh`** — the same operation for the model. It knows which turn it is running inside, so it waits for that turn to end before restarting, up to a limit.
- **`list_running_sessions`** — returns the sessions with a turn in flight as `workspace / session title`, one per line.

## How to use it

Type `/restart` and press Enter. Nothing else is required: the running sessions are the ones that come back, and sessions that were idle stay idle.

Ask the model to "restart DSH" and it calls `restart_dsh`; ask it "what is running" and it calls `list_running_sessions`.

## Limitations worth knowing before you use it

- **Desktop application only.** Under `dsh web` or a headless host there is no application process to relaunch, so the command returns an error result and the tool explains why; neither one touches anything.
- **The restart is a process restart, not the app's own quit path.** The Electron shell exposes no relaunch interface to a Host plugin, so a detached helper ends the process tree and starts the executable again. The window goes away and returns in about three to five seconds.
- **Only user sessions are recorded.** Sessions created by a delegated subagent are neither listed nor resumed on their own; their work belongs to the parent session that started them.
- **"Running" means a turn is advancing right now.** A session that is open but waiting for input is not listed and is not resumed.
- **An unwritable state directory aborts the restart.** If the sessions to resume cannot be recorded, the application is left running rather than closed and half-restored.

## Configuration

Every field has a default and the package ships no configuration block of its own, so values written into the profile's patch layer survive an upgrade of this package.

| Field | Default | Meaning |
|---|---|---|
| `autoResume` | `true` | hand the recorded sessions a "continue" after the restart |
| `resumePrompt` | a short continue instruction | the message each resumed session receives |
| `resumeDelayMs` | `2500` | how long the fresh process waits before resuming |
| `cancelTimeoutMs` | `20000` | total budget for cancelling the other running turns |
| `quietWaitMs` | `60000` | cap on waiting for the caller's own turn to end |
| `gracefulExitMs` | `3000` | how long the application gets to close before it is forced |
| `relaunchDelayMs` | `800` | delay between the handoff and the window going away |
| `stateDir` | empty | override the state directory; empty means `$DSH_HOME/mini-kit` |
| `snapshotEnabled` | `true` | keep rolling backups of the session store |
| `snapshotInitialDelayMs` | `180000` | delay before the first backup, so it never competes with boot |
| `snapshotIntervalMs` | `1800000` | interval between backups |
| `snapshotKeep` | `5` | how many backups to keep |
| `snapshotBudgetMs` | `120000` | hard budget for one backup run |
| `snapshotCopyContent` | `true` | copy content; `false` records only the file tree |
| `snapshotDir` | empty | override the backup root; empty means `<stateDir>/snapshots` |
| `snapshotHome` | empty | override the captured store; empty means `$DSH_HOME` or `~/.dsh` |

## Session backups

`session.v4.jsonl.zstd` under `$DSH_HOME/sessions/<workspace>/<session>/` is the only copy of a conversation. Nothing in the harness keeps a second one, so re-registering a workspace under a different path — which is what happens when a project directory is renamed and its workspace record is edited — can strand that history.

This package therefore keeps `snapshotKeep` rolling snapshots of two subtrees:

| Captured | Written to | Layout |
|---|---|---|
| `sessions/` | `logs/` | one folder per workspace, flattened to `w00`, `w01`, … |
| `storages/session_projcache/` | `projcache/` | flat |

Three properties are deliberate, and each comes from a measured failure of an earlier design:

- **Nothing happens at startup.** Activation arms one timer and returns. The first run waits `snapshotInitialDelayMs`, and the copying runs in a worker thread with its own budget, so plugin load time is unchanged.
- **A backup is incremental.** Each file is compared against the newest snapshot by `(size, mtimeMs)`; unchanged files are hard-linked into the new snapshot instead of copied. Measured on a real 307 MB store: the first run took 1.1 s, a run with one changed log copied 1.1 MB and linked 532 files, and an unchanged run finished in 89 ms having copied nothing.
- **Paths stay short.** The workspace directory name in the store is an encoded absolute path (~120 characters), so mirroring it inside a snapshot pushed paths past the 260-character legacy Win32 limit — measured 288 characters, which made the copy unreadable to PowerShell and Explorer even though Node had written it. Flattening to `w00` brings the longest path down to 158, and `manifest.json` keeps the `w00` → real-directory mapping a restore needs.

Each snapshot carries a `manifest.json` listing every file it holds (`p` path, `src` original absolute path, `size`, `mtimeMs`) plus that workspace mapping, so a restore does not have to guess.

Backups are also reachable from the model: `session_backups` reports the schedule and the latest snapshot, and `session_backups` with `run: true` takes one immediately.

## Where its state lives

Under `$DSH_HOME/mini-kit`, which is `~/.dsh/mini-kit` by default: the record of sessions to resume, the claimed copy of that record, a log written by the helper that performs the restart, and `snapshots/` with its `snapshot-state.json`. When a restart does not happen, that log is the first thing to read.
