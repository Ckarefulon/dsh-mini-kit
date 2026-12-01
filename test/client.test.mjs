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

const SOURCE = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')

/** A React just real enough to build and inspect a tree. */
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat() }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
}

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

/** Text content of a rendered tree, depth first. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return [textOf(node.children)].flat().join(' ')
}

/** Every element in a tree whose `data-tool` matches. */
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
  const locale = options.withLocale === false ? undefined : {
    getSnapshot: () => ({ active: options.activeLocale ?? 'en' }),
  }
  const ctx = {
    effect(callback) {
      const disposer = callback()
      disposers.push(typeof disposer === 'function' ? disposer : () => {})
      return disposer
    },
    get: (name) => (name === 'locale' ? locale : undefined),
    slots: {
      inject(key, callback) {
        assert.equal(key, 'tool.call.toolview')
        return callback()
      },
      register(spec, component) {
        registrations.push({ key: spec.key, component, inject: spec.inject })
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
  return { ...loaded, ctx, registrations, rows, disposers }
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
