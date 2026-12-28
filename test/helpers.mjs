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
  /** Every `ctx.tools.register()` call, in order (the unscoped view also lists included sources). */
  const directTools = []
  /** Live sources added through `ctx.tools.include()`, consulted per Agent. */
  const toolIncludes = []
  const commands = []
  const effects = []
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

  /**
   * Workspace records in the 0.4.0 shape: the entity names its default
   * environment and carries no `path`; the registry's `environments` table
   * resolves the directory. Fixtures are written as `{ path, title }` and
   * turned into that shape here, so code that still reads `workspace.path`
   * sees `undefined` exactly as it would on 0.4.0.
   */
  const workspaceRecords = (options.workspaces ?? []).map((workspace, index) => ({
    id: workspace.id ?? `ws-${index + 1}`,
    defaultEnvironmentId: workspace.environmentId ?? `env-${index + 1}`,
    title: workspace.title ?? '',
    path: workspace.path,
  }))
  const environmentsById = new Map(workspaceRecords.map((record) => [record.defaultEnvironmentId, record.path]))

  const services = {
    sessionProjections: {
      getProjections(session) {
        return { asOfSeq: 1, values: { title: titles.get(session.id) ?? null } }
      },
    },
    workspaceRegistry: {
      list() {
        return workspaceRecords.map((record) => ({
          id: record.id,
          defaultEnvironmentId: record.defaultEnvironmentId,
          title: record.title,
        }))
      },
      environments: {
        mainDirectory(id) {
          if (!environmentsById.has(id)) throw new Error(`environment "${id}" is unknown`)
          return environmentsById.get(id)
        },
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
      register(definition) {
        directTools.push(definition)
        tools.push(definition)
        const disposer = () => {}
        disposers.push(disposer)
        return disposer
      },
      /**
       * `ctx.tools.include(source)`: the source keeps ownership and is asked
       * again for every query, the unscoped one included.
       */
      include(source) {
        for (const definition of source.getAll()) {
          if (tools.some((tool) => tool.name === definition.name)) {
            throw new Error(`tool "${definition.name}" is already registered`)
          }
          tools.push(definition)
        }
        const entry = { source }
        toolIncludes.push(entry)
        const disposer = () => {
          const at = toolIncludes.indexOf(entry)
          if (at !== -1) toolIncludes.splice(at, 1)
        }
        disposers.push(disposer)
        return disposer
      },
      /**
       * The entries one viewing scope sees, as `ToolStep.capture(ctx.tools, agent)`
       * reads them: direct registrations plus every included source asked for
       * that Agent.
       */
      getAll(scope) {
        return [...directTools, ...toolIncludes.flatMap((entry) => entry.source.getAll(scope))]
      },
      get(name, scope) {
        return this.getAll(scope).find((tool) => tool.name === name)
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
      // Cordis hands the callback a context that exposes the injected services
      // as properties (`child.settings`), not only through `get`.
      const child = Object.create(ctx)
      child.get = (name, strict) => (name in child ? child[name] : ctx.get(name, strict))
      for (const name of names) child[name] = services[name]
      return callback(child)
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
      // DSH's agent registry lists a created Agent from its announcement on, and
      // stops listing it once disposed. Mirror that so per-Agent tool sets and
      // `ctx.agents.list()` stay in agreement.
      if (name === 'agent/created') {
        const agent = args[0]?.agent
        if (agent !== undefined && agent !== null && !agentById.has(agent.id)) agentById.set(agent.id, agent)
      } else if (name === 'agent/disposed') {
        const agent = args[0]?.agent
        if (agent !== undefined && agent !== null) agentById.delete(agent.id)
      }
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
    ctx, tools, directTools, commands, effects, disposers, cancels, followups,
    sessionById, agentById, services, injections, presentations,
    /**
     * Tool names one Agent may see right now.
     *
     * @param {object} agent
     * @returns {string[]}
     */
    visibleTools(agent) {
      return ctx.tools.getAll(agent).map((tool) => tool.name)
    },
  }
}
