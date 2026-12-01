/**
 * The browser half, exercised in Node.
 *
 * `client/index.js` ships as a hand-written `__ModuleLoader__` bundle, so nothing
 * in the repository compiles or type-checks it: without this file the only test
 * of the thing that draws the rows would be a human looking at a transcript.
 * Here the loader, React, and `document` are the smallest fakes that let the
 * bundle run, and the assertions are exactly the defect the browser half exists
 * to fix — a row that used to read like a bare wire name now carries a title and
 * a sentence.
 *
 * The fakes are deliberately dumb: `createElement` returns a plain tree and
 * `useState` ignores its setter, which is enough because the rows are pure
 * functions of the tool-call slice.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { DEFAULTS } from '../lib/index.js'

const SOURCE = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')

/** A React just real enough to build and inspect a tree. */
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat() }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  /**
   * Run an effect's setup once and keep its cleanup.
   *
   * A real renderer would re-run it on dependency change and abort on unmount;
   * the rows and the page read a snapshot source and nothing else, so running the
   * setup once is enough to observe the render they produce.
   */
  useEffect(setup) {
    const cleanup = setup()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  },
}

/** Cleanups collected from `useEffect`, drained by a test that cares. */
const cleanups = []

/**
 * Load the bundle the way the page does.
 *
 * @param {object} [options]
 * @param {string} [options.activeLocale]
 * @param {boolean} [options.withLocale]
 */
function load(options = {}) {
  /** @type {{ id?: string, factory?: Function } | null} */
  let registration = null
  const appended = []
  const window = {
    __ModuleLoader__: {
      load({ id, factory }) {
        registration = { id, factory }
      },
    },
  }
  const document = {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: (node) => appended.push(node) },
  }

  const run = new Function('window', 'document', 'require', SOURCE)
  run(window, document, (request) => {
    assert.equal(request, 'react', `the bundle may only request baseline modules, got "${request}"`)
    return React
  })

  assert.ok(registration, 'the bundle must register a factory')
  const bundle = registration.factory((request) => {
    assert.equal(request, 'react')
    return React
  })
  return { id: registration.id, bundle, document, appended, options }
}

/**
 * Expand function components into the host elements they return.
 *
 * A real renderer calls a component and keeps its output; this fake must do the
 * same, or `textOf` and `findBy` would only ever see the `<Field>` wrapper and
 * never the switch inside it.
 *
 * @param {unknown} node rendered tree node
 * @returns {unknown} the same tree with every function component resolved
 */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand)
  if (node === null || node === undefined || typeof node !== 'object') return node
  const children = (node.children ?? []).map(expand)
  if (typeof node.type === 'function') {
    // React hands children down through props; the fake does too.
    const props = children.length === 0 ? node.props : { ...node.props, children }
    return expand(node.type(props))
  }
  return { ...node, children }
}

/** Text content of a rendered tree, depth first. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return [textOf(node.children)].flat().join(' ')
}

/** Every element in a tree whose predicate matches. */
function findBy(nodes, predicate) {
  const found = []
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (predicate(node)) found.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(nodes)
  return found
}

/**
 * Install the bundle against a fake client context.
 *
 * @param {object} [options] forwarded to {@link load}
 */
function install(options = {}) {
  const loaded = load(options)
  /** @type {Array<{ key: string, component: Function, inject: Function }>} */
  const registrations = []
  /** @type {Array<() => void>} */
  const disposers = []
  /** @type {Array<{ name: string, component: unknown }>} */
  const sections = []
  /** Every `set`/`unset` the page issued. */
  const writes = []
  const locale = options.withLocale === false ? undefined : {
    getSnapshot: () => ({ active: options.activeLocale ?? 'en' }),
  }
  let formValue = { ...DEFAULTS, ...(options.value ?? {}) }
  const listeners = new Set()
  const form = {
    getSnapshot: () => ({
      status: options.status ?? 'ready',
      value: formValue,
      base: undefined,
      user: undefined,
      revision: 1,
      writable: options.writable !== false,
    }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(field, next) { writes.push(['set', field, next]); return Promise.resolve(true) },
    unset(field) { writes.push(['unset', field]); return Promise.resolve(true) },
    mutate(ops) { writes.push(['mutate', ops]); return Promise.resolve(true) },
  }
  const configForms = options.withForms === false ? undefined : { get: () => form }
  const ctx = {
    effect(callback) {
      const disposer = callback()
      disposers.push(typeof disposer === 'function' ? disposer : () => {})
      return disposer
    },
    get: (name) => {
      if (name === 'locale') return locale
      if (name === 'configForms') return configForms
      return undefined
    },
    configForms,
    slots: {
      inject(key, callback) {
        return callback()
      },
      register(spec, component) {
        if (spec.name === 'settings.section') sections.push({ spec, component })
        else registrations.push({ key: spec.key, component, inject: spec.inject })
        return () => {}
      },
    },
  }
  loaded.bundle.apply(ctx)

  const rows = new Map()
  for (const registration of registrations) {
    rows.set(registration.key, {
      component: registration.component,
      // The slot hands the component the owner props plus whatever `inject` returns.
      render: (props) => registration.component({ ...props, ...registration.inject() }),
    })
  }
  return { ...loaded, ctx, registrations, rows, disposers, sections, writes, form, setValue: (next) => { formValue = { ...formValue, ...next } } }
}

/** A started call slice, the shape the transcript hands a row. */
function startedCall(name) {
  return { phase: 'start', callId: 'call-1', name, argsRaw: '{}', subCalls: [] }
}

/** A settled call slice with text content. */
function settledCall(name, text, extra = {}) {
  return {
    kind: 'tool-result',
    seq: 1,
    time: 0,
    callId: 'call-1',
    name,
    content: [{ type: 'text', text }],
    isError: false,
    call: { name, argsRaw: '{}' },
    subCalls: [],
    ...extra,
  }
}

test('the bundle registers itself under the package name and asks only for slots', () => {
  const { id, bundle } = load()
  assert.equal(id, 'dsh-mini-kit')
  assert.deepEqual(bundle.inject, ['slots'])
  assert.equal(typeof bundle.apply, 'function')
})

test('exactly the two model-facing tools get a row, keyed by their wire names', () => {
  const { registrations, rows } = install()
  assert.deepEqual([...rows.keys()].sort(), ['list_running_sessions', 'restart_dsh'])
  for (const registration of registrations) {
    assert.equal(typeof registration.component, 'function')
    // The row needs the client context to read the active language.
    assert.equal(typeof registration.inject, 'function')
  }
})

test('a pending restart call draws a title and an explanation, not a bare word', () => {
  const { rows } = install()
  const text = textOf(rows.get('restart_dsh').render({
    toolName: 'restart_dsh',
    phase: 'start',
    block: startedCall('restart_dsh'),
  }))
  assert.match(text, /Restart DSH/u)
  assert.match(text, /The app closes and reopens/u)
})

test('a pending list call draws its own title and explanation', () => {
  const { rows } = install()
  const text = textOf(rows.get('list_running_sessions').render({
    toolName: 'list_running_sessions',
    phase: 'start',
    block: startedCall('list_running_sessions'),
  }))
  assert.match(text, /Running sessions/u)
  assert.match(text, /workspace \/ session title/u)
})

test('a settled call shows what happened instead of what it would do', () => {
  const { rows } = install()
  const text = textOf(rows.get('list_running_sessions').render({
    toolName: 'list_running_sessions',
    phase: 'result',
    block: settledCall('list_running_sessions', '1 running session(s):\n- Alpha / Fix the login page'),
  }))
  // The collapsed row carries the first line; the whole text waits behind the disclosure.
  assert.match(text, /1 running session\(s\):/u)
  assert.equal(text.includes('Fix the login page'), false)
})

test('a failure keeps the row title and surfaces the error text', () => {
  const { rows } = install()
  const text = textOf(rows.get('restart_dsh').render({
    toolName: 'restart_dsh',
    phase: 'result',
    block: settledCall('restart_dsh', 'There is no desktop app to relaunch.', { isError: true }),
  }))
  assert.match(text, /Restart DSH/u)
  assert.match(text, /no desktop app/u)
})

test('an interrupted call says so rather than inventing an output', () => {
  const { rows } = install()
  const text = textOf(rows.get('restart_dsh').render({
    toolName: 'restart_dsh',
    phase: 'result',
    block: settledCall('restart_dsh', '', { error: { name: 'Interrupted', code: 'interrupted' } }),
  }))
  assert.match(text, /Interrupted/u)
})

test('the copy follows the active language, and an absent locale service still draws', () => {
  const zh = install({ activeLocale: 'zh-CN' })
  const zhText = textOf(zh.rows.get('restart_dsh').render({
    toolName: 'restart_dsh',
    phase: 'start',
    block: startedCall('restart_dsh'),
  }))
  assert.match(zhText, /重启 DSH/u)

  const bare = install({ withLocale: false })
  const fallback = textOf(bare.rows.get('restart_dsh').render({
    toolName: 'restart_dsh',
    phase: 'start',
    block: startedCall('restart_dsh'),
  }))
  assert.match(fallback, /Restart DSH/u)
})

test('a settled call with output is expandable, and a host-supplied disclosure drives it', () => {
  const { rows } = install()
  let toggled = 0
  const tree = rows.get('list_running_sessions').render({
    toolName: 'list_running_sessions',
    phase: 'result',
    block: settledCall('list_running_sessions', '2 running session(s):\n- Alpha / Fix the login page'),
    useDisclosure: () => ({ expanded: true, setExpanded() {}, toggle() { toggled += 1 } }),
  })
  const [row] = findBy(tree, (node) => node.props?.['data-expandable'] !== undefined)
  assert.ok(row, 'a row with output must be expandable')
  assert.equal(row.props['aria-expanded'], true)
  row.props.onClick()
  assert.equal(toggled, 1, 'the slot hook must own the open state')
  // Expanded, the body carries the whole recorded text, not just the summary line.
  const body = findBy(tree, (node) => node.props?.['data-tool-output'] !== undefined)
  assert.equal(body.length, 1)
  assert.equal(textOf(body[0]), '2 running session(s):\n- Alpha / Fix the login page')
})

test('a completed call with no text offers no disclosure, so nothing opens onto nothing', () => {
  const { rows } = install()
  const tree = rows.get('list_running_sessions').render({
    toolName: 'list_running_sessions',
    phase: 'result',
    block: settledCall('list_running_sessions', ''),
  })
  const expandable = findBy(tree, (node) => node.props?.['data-expandable'] !== undefined)
  assert.equal(expandable.length, 0)
})

test('the stylesheet is appended once and disposed with the plugin', () => {
  const { appended, document, disposers } = install()
  assert.equal(appended.length, 1)
  assert.equal(appended[0].textContent.includes('dsh-mini-kit-row'), true)
  const style = appended[0]
  let removed = false
  style.remove = () => { removed = true }
  document.getElementById = (id) => (id === style.id ? style : null)
  for (const dispose of disposers) dispose()
  assert.equal(removed, true)
})

// ---------------------------------------------------------------------------
// The Settings page
// ---------------------------------------------------------------------------

/** Render the page the way the settings shell does: component + inject face. */
function renderPage(options = {}) {
  const installed = install(options)
  const section = installed.sections[0]
  assert.ok(section, 'the page must be registered into settings.section')
  return {
    ...installed,
    section,
    // Component functions are resolved so the assertions see real markup.
    tree: expand(section.component({ ...section.spec.inject() })),
  }
}

/** Every switch in a rendered page, in document order. */
function switches(tree) {
  return findBy(tree, (node) => node.props?.role === 'switch')
}

test('the page is registered into the settings navigation under its own id', () => {
  const { section } = renderPage()
  assert.equal(section.spec.name, 'settings.section')
  assert.equal(section.spec.id, 'dsh-mini-kit')
  assert.equal(typeof section.spec.order, 'number')
  assert.equal(typeof section.spec.label, 'function')
  // The navigation label is the page's own noun, and follows the language.
  assert.equal(String(section.spec.label()), 'Mini Kit')
  const zh = renderPage({ activeLocale: 'zh-CN' })
  assert.equal(String(zh.section.spec.label()), '工具包')
})

test('no page is registered where the settings domain is not served', () => {
  const installed = install({ withForms: false })
  assert.deepEqual(installed.sections, [])
  // The tool rows still exist: losing the page must not cost the transcript.
  assert.equal(installed.rows.size, 2)
})

test('the page leads with an explanation and then states every switch it owns', () => {
  const { tree } = renderPage()
  const text = textOf(tree)
  assert.match(text, /take effect immediately/u)
  // Every capability gets its own labelled switch and a sentence about it.
  assert.match(text, /Allow restarting/u)
  assert.match(text, /Continue sessions after a restart/u)
  assert.match(text, /Allow listing running sessions/u)
  assert.match(text, /Automatic backups/u)
  assert.equal(switches(tree).length, 5)
})

/** Named positions in the page's switch order, so a reordering fails loudly. */
const SWITCH = { restart: 0, resume: 1, sessions: 2, snapshots: 3, copyContent: 4 }

/** Named positions among the page's numeric inputs. */
const NUMBER = { resumeDelay: 0, quietWait: 1, interval: 2, initialDelay: 3, keep: 4, budget: 5 }

test('each switch reports the value the Host actually stores', () => {
  const { tree } = renderPage({ value: { restartEnabled: false, snapshotEnabled: false } })
  const all = switches(tree)
  assert.equal(all[SWITCH.restart].props['aria-checked'], 'false')
  assert.equal(all[SWITCH.resume].props['aria-checked'], 'true')
  assert.equal(all[SWITCH.sessions].props['aria-checked'], 'true')
  assert.equal(all[SWITCH.snapshots].props['aria-checked'], 'false')
})

test('flipping a switch writes the config field the Host reads', () => {
  const { tree, writes } = renderPage()
  switches(tree)[SWITCH.restart].props.onClick()
  assert.deepEqual(writes.at(-1), ['set', 'restartEnabled', false])

  switches(tree)[SWITCH.snapshots].props.onClick()
  assert.deepEqual(writes.at(-1), ['set', 'snapshotEnabled', false])
})

test('copying content has its own switch because it trades space for restorability', () => {
  const { tree, writes } = renderPage()
  const copySwitch = switches(tree)[SWITCH.copyContent]
  assert.equal(copySwitch.props['aria-checked'], 'true')
  copySwitch.props.onClick()
  assert.deepEqual(writes.at(-1), ['set', 'snapshotCopyContent', false])
})

test('numbers are edited in the unit the label shows and stored in milliseconds', () => {
  const { tree, writes } = renderPage()
  const numbers = findBy(tree, (node) => node.props?.type === 'number')
  const interval = numbers[NUMBER.interval]
  assert.equal(interval.props.value, String(Math.round(DEFAULTS.snapshotIntervalMs / 60000)))
  interval.props.onChange({ target: { value: '45' } })
  interval.props.onBlur({ target: { value: '45' } })
  assert.deepEqual(writes.at(-1), ['set', 'snapshotIntervalMs', 45 * 60000])
})

test('a nonsense number keeps the stored value instead of writing it', () => {
  const { tree, writes } = renderPage()
  const keep = findBy(tree, (node) => node.props?.type === 'number')[NUMBER.keep]
  keep.props.onChange({ target: { value: '0' } })
  keep.props.onBlur({ target: { value: '0' } })
  assert.equal(writes.length, 0, 'a value below the minimum must not be written')
  // An emptied field is the same story: no write, and no NaN on the way out.
  keep.props.onBlur({ target: { value: '' } })
  assert.equal(writes.length, 0)
})

test('a dependent field is disabled while its feature is off', () => {
  const { tree } = renderPage({ value: { snapshotEnabled: false } })
  const numbers = findBy(tree, (node) => node.props?.type === 'number')
  // Interval, first delay, keep, budget — all meaningless without the feature.
  const snapshotInputs = numbers.slice(NUMBER.interval)
  assert.equal(snapshotInputs.length, 4)
  assert.equal(snapshotInputs.every((node) => node.props.disabled === true), true)
  // The switch that turns it back on stays live.
  assert.equal(switches(tree)[SWITCH.snapshots].props.disabled, false)
})

test('a read-only profile shows the values but refuses to edit them', () => {
  const { tree } = renderPage({ writable: false })
  assert.equal(textOf(tree).includes('take effect immediately'), true)
  assert.equal(switches(tree).every((node) => node.props.disabled === true), true)
})

test('an unavailable namespace explains itself rather than showing empty controls', () => {
  const { tree } = renderPage({ status: 'unavailable' })
  assert.match(textOf(tree), /does not accept writes|Reading configuration/u)
  assert.equal(switches(tree).length, 0)
})
