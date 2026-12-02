/**
 * A context just real enough to drive the plugin's own modules.
 *
 * The plugin talks to five services, and a test that re-implemented them would
 * test the re-implementation. This records every registration so the suite can
 * assert on what the plugin actually asked the Host to do.
 */

/** @param {number} ms */
export const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * @param {object} spec
 * @param {string} spec.id
 * @param {boolean} [spec.running]
 * @param {string | null} [spec.cwd]
 * @param {string | null} [spec.title]
 * @param {string | null} [spec.parentSession]
 * @param {string | null} [spec.origin]
 */
export function makeSession(spec) {
  const session = {
    id: spec.id,
    header: {
      cwd: spec.cwd ?? undefined,
      parentSession: spec.parentSession ?? undefined,
      origin: spec.origin ?? undefined,
    },
  }
  return session
}

/**
 * @param {object} [options]
 * @param {Array<object>} [options.sessions] session specs
 * @param {Array<{ path: string, title?: string }>} [options.workspaces]
 * @param {Record<string, unknown>} [options.services] extra services by name
 */
export function createFakeContext(options = {}) {
  /** @type {any[]} */
  const sessionList = []
  /** @type {Map<string, any>} */
  const agentById = new Map()
  /** @type {Map<string, any>} */
  const sessionById = new Map()
  /** @type {string[]} */
  const cancels = []
  /** @type {Array<{ id: string, content: unknown, source: unknown, role: unknown, messageId: unknown }>} */
  const followups = []
  /** @type {Array<() => void>} */
  const disposers = []

  const tools = []
  const commands = []
  const effects = []
  /** Step-time activation conditions, by tool name. */
  const toolOptions = new Map()
  /** Service names each `ctx.inject` call asked for. */
  const injections = []
  /** `settings.configure` calls, so a test can assert the page policy. */
  const presentations = []
  /** Event listeners, by event name. */
  const events = new Map()

  const titles = new Map()
  for (const spec of options.sessions ?? []) {
    const session = makeSession(spec)
    sessionList.push(session)
    sessionById.set(spec.id, session)
    titles.set(spec.id, spec.title ?? null)
    agentById.set(spec.id, {
      id: spec.id,
      status: spec.running === true ? 'running' : 'idle',
      cancel(cause) {
        cancels.push(`${spec.id}:${cause?.kind ?? 'unknown'}`)
        this.status = 'idle'
      },
      whenIdle() {
        return Promise.resolve()
      },
      followup(payload) {
        followups.push({
          id: spec.id,
          content: payload?.content,
          source: payload?.source,
          role: payload?.role,
          messageId: payload?.id,
        })
      },
    })
  }

  const services = {
    sessionProjections: {
      snapshot(session) {
        return { asOfSeq: 1, values: { title: titles.get(session.id) ?? null } }
      },
    },
    workspaceRegistry: {
      list() {
        return (options.workspaces ?? []).map((workspace) => ({
          path: workspace.path,
          title: workspace.title ?? '',
        }))
      },
    },
    settings: {
      configure(presentation) {
        presentations.push(presentation)
        return () => {}
      },
    },
    ...options.services,
  }

  const ctx = {
    logger: {
      info() {},
      warn() {},
      error() {},
    },
    sessions: {
      list() {
        return [...sessionList]
      },
      async flush() {
        return true
      },
    },
    agents: {
      get(id) {
        return agentById.get(id)
      },
      list() {
        return [...agentById.values()]
      },
      /** Turn boundary the preset default reads before swapping a composition. */
      turnBoundaryOf() {
        return { openTurnStartSeq: null, lastTurn: 0 }
      },
    },
    tools: {
      register(definition, options = {}) {
        tools.push(definition)
        toolOptions.set(definition.name, options)
        const disposer = () => {}
        disposers.push(disposer)
        return disposer
      },
    },
    commands: {
      register(definition) {
        commands.push(definition)
        const disposer = () => {}
        disposers.push(disposer)
        return disposer
      },
    },
    effect(callback) {
      effects.push(callback)
      return callback()
    },
    /**
     * Optional-service injection, as cordis provides it: the callback runs with a
     * child context once the services exist. The fake context always has them, so
     * this runs immediately — which is what makes a `settings.configure` call
     * visible to the tests.
     *
     * @param {string[]} names services the callback needs
     * @param {(child: any) => unknown} callback
     */
    inject(names, callback) {
      injections.push(names)
      for (const name of names) {
        if (services[name] === undefined) return
      }
      return callback(ctx)
    },
    /**
     * Event subscription. Listeners are recorded so a test can drive the event
     * the plugin listens for; the returned value is the disposer cordis expects.
     *
     * @param {string} name event name
     * @param {Function} listener
     */
    on(name, listener) {
      const listeners = events.get(name) ?? []
      listeners.push(listener)
      events.set(name, listeners)
      const dispose = () => {
        const current = events.get(name) ?? []
        const index = current.indexOf(listener)
        if (index !== -1) current.splice(index, 1)
      }
      disposers.push(dispose)
      return dispose
    },
    /** @param {string} name @param {...unknown} args */
    async emit(name, ...args) {
      for (const listener of [...(events.get(name) ?? [])]) await listener(...args)
    },
    get(name) {
      return services[name]
    },
  }

  // Cordis exposes an injected service as a property on the calling context, so
  // `child.settings.configure(...)` and `ctx.get('settings')` must agree here.
  for (const [name, service] of Object.entries(services)) {
    if (ctx[name] === undefined) ctx[name] = service
  }
  ctx.fiber = { uid: 'fake-fiber' }

  return {
    ctx, tools, toolOptions, commands, effects, disposers, cancels, followups,
    sessionById, agentById, services, injections, presentations,
  }
}
