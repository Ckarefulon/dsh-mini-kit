// dsh-mini-kit — browser half.
//
// What this file is for: one thing only. The Web client draws a tool call it has
// no dedicated view for as `Tool call · <wire name>` plus whatever its arguments
// stringify to, which for these two tools is literally `{}` — a row with a bare
// word in it. This bundle registers the `tool.call.toolview` entries for our two
// model-facing tools so they read like every other row in the transcript: a
// title, one sentence saying what the call does, and the recorded output
// underneath when there is any.
//
// Why a keyed toolview rather than the Host-side `presentCall` render intent:
// the installed client dispatches atomic tool views by wire tool name and derives
// titles from its own tables, so a row can only be guaranteed a title here.
//
// Hand-written on purpose — there is no build step in this repository, so no JSX,
// no CSS modules, and no imports beyond the browser module table. React comes from
// the shell's shared table; requiring anything else would need a `dsh.client.external`
// entry and a compiler.
//
// Nothing here is destructive: this half only draws. Every capability it presents
// lives in the Host half, so a browser that fails to load this file loses the
// nicer rows, not the restart.
window.__ModuleLoader__.load({
  id: 'dsh-mini-kit',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    /**
     * UI copy, in the two languages DSH ships.
     *
     * Read through this table rather than `ctx.locale.register`, and the reason is
     * the active language, not the mechanism: registering a namespace would add a
     * startup-order dependency on a service that lite compositions may not mount at
     * all, to translate four short strings. The service is still consulted for
     * which language is active, so the row follows the user's choice either way.
     */
    const DICT = {
      zh: {
        'restart.title': '重启 DSH',
        'restart.description': '关掉应用再重新打开，正在运行的会话会在重启后继续。',
        'sessions.title': '正在运行的会话',
        'sessions.description': '此刻有轮次在推进的会话，按「工作区 / 会话名」列出。',
        'row.preparing': '准备中',
        'row.running': '运行中',
        'row.failed': '失败',
        'row.stopped': '已中断',
      },
      en: {
        'restart.title': 'Restart DSH',
        'restart.description': 'The app closes and reopens; running sessions carry on afterwards.',
        'sessions.title': 'Running sessions',
        'sessions.description': 'Sessions advancing a turn right now, as workspace / session title.',
        'row.preparing': 'Preparing',
        'row.running': 'Running',
        'row.failed': 'Failed',
        'row.stopped': 'Interrupted',
      },
    }

    /** Row-shape keys per wire tool name; an unlisted tool falls back to its own name. */
    const ROWS = {
      restart_dsh: { title: 'restart.title', description: 'restart.description' },
      list_running_sessions: { title: 'sessions.title', description: 'sessions.description' },
    }

    /** Inline SVG passed through `currentColor` so it follows the row's state color. */
    function glyph() {
      // Four rounded cells with one filled: the kit itself, not any one capability.
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 1.5, y: 1.5, width: 5.6, height: 5.6, rx: 1.6, fill: 'currentColor' }),
        h('rect', { x: 8.9, y: 1.5, width: 5.6, height: 5.6, rx: 1.6, stroke: 'currentColor', 'stroke-width': 1.3 }),
        h('rect', { x: 1.5, y: 8.9, width: 5.6, height: 5.6, rx: 1.6, stroke: 'currentColor', 'stroke-width': 1.3 }),
        h('rect', { x: 8.9, y: 8.9, width: 5.6, height: 5.6, rx: 1.6, stroke: 'currentColor', 'stroke-width': 1.3 }),
      )
    }

    /** Flatten a settled result's content blocks, matching the generic row's contract. */
    function resultText(block) {
      if (!('kind' in block)) return null
      const parts = []
      for (const item of block.content) {
        parts.push(item.type === 'text' ? item.text : JSON.stringify(item, null, 2))
      }
      if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
      return parts.join('\n') || null
    }

    function firstLine(text) {
      const newline = text.indexOf('\n')
      return newline === -1 ? text : text.slice(0, newline)
    }

    /** Lifecycle derived only from the durable call slice, so a replay draws the same row. */
    function stateOf(block) {
      if (!('kind' in block)) return block.phase === 'preparing' ? 'preparing' : 'running'
      if (block.error?.code === 'interrupted') return 'stopped'
      return block.isError ? 'error' : 'ok'
    }

    const S = {
      card: { display: 'flex', flexDirection: 'column' },
      row: {
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        minWidth: 0,
        height: 'calc(24px + var(--dsh-content-font-delta, 0px))',
        color: 'var(--dsw-alias-label-tertiary)',
        transition: 'color 100ms ease',
        cursor: 'default',
      },
      leading: {
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 'calc(16px + var(--dsh-content-font-delta, 0px))',
        height: 'calc(16px + var(--dsh-content-font-delta, 0px))',
        marginRight: 6,
      },
      title: {
        flex: 'none',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
        lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
      },
      separator: {
        flex: 'none',
        width: 2,
        height: 2,
        borderRadius: 1,
        margin: '0 8px',
        background: 'var(--dsw-alias-label-caption, currentColor)',
        opacity: 0.6,
      },
      summary: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
        lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
      },
      body: {
        margin: '4px 0 4px 4px',
        maxHeight: 240,
        overflow: 'auto',
        padding: '10px 12px',
        border: '0.5px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-lg, 10px)',
        background: 'var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-1))',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'var(--dsw-font-markdown-code-block-small, 12px/1.5 ui-monospace, monospace)',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
      },
      visuallyHidden: {
        position: 'absolute',
        width: 1,
        height: 1,
        overflow: 'hidden',
        clip: 'rect(0 0 0 0)',
        whiteSpace: 'nowrap',
      },
    }

    /** Hover tint needs a stylesheet; inline styles cannot express a pseudo-class. */
    const STYLE_ID = 'dsh-mini-kit-toolview'
    const STYLES = `
.dsh-mini-kit-row[data-expandable] { cursor: pointer; }
@media (hover: hover) { .dsh-mini-kit-row:hover { color: var(--dsw-alias-label-secondary); } }
.dsh-mini-kit-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 4px; }
@media (prefers-reduced-motion: reduce) { .dsh-mini-kit-row { transition: none; } }
`

    /**
     * One transcript row for either tool.
     *
     * @param {object} props - keyed tool-call owner props plus the injected `ctx`.
     * @returns {object} the row element.
     */
    /**
     * Stand-in for the slot's disclosure hook.
     *
     * The owner props supply their own hook, whose state resets when the enclosing
     * Turn collapses; this one only covers a host that omits it. Choosing between
     * them is safe as a hook because both call exactly one `useState` and the choice
     * never changes for a given row.
     */
    function useOwnDisclosure() {
      const [expanded, setExpanded] = React.useState(false)
      return {
        expanded,
        setExpanded,
        toggle: () => setExpanded((value) => !value),
      }
    }

    function MiniKitRow(props) {
      const { toolName, block, ctx } = props
      const copy = ROWS[toolName] ?? { title: null, description: null }
      const state = stateOf(block)
      const output = resultText(block)
      const useDisclosure = typeof props.useDisclosure === 'function' ? props.useDisclosure : useOwnDisclosure
      const disclosure = useDisclosure()
      const expandable = output !== null
      const open = disclosure.expanded && expandable

      const locale = ctx?.get?.('locale')
      let lang = 'en'
      try {
        const active = String(locale?.getSnapshot?.().active ?? '')
        if (active.toLowerCase().startsWith('zh')) lang = 'zh'
      } catch {
        // A missing or unhealthy locale service is not a reason to lose the row.
      }
      const text = (key) => DICT[lang]?.[key] ?? DICT.en[key] ?? key

      const status = state === 'preparing' ? text('row.preparing')
        : state === 'running' ? text('row.running')
          : state === 'error' ? text('row.failed')
            : state === 'stopped' ? text('row.stopped')
              : null
      const title = copy.title === null ? toolName : text(copy.title)
      // A settled call says what actually happened; a pending one says what it will do.
      const summary = state === 'error' && output !== null ? firstLine(output)
        : state === 'stopped' ? text('row.stopped')
          : state === 'ok' && output !== null ? firstLine(output)
            : copy.description === null ? '' : text(copy.description)
      const summaryColor = state === 'error' ? 'var(--dsw-alias-state-error-primary)'
        : state === 'stopped' ? 'var(--dsw-alias-state-warn-primary)'
          : 'inherit'

      const toggle = () => {
        if (expandable) disclosure.toggle()
      }
      const onKeyDown = (event) => {
        if (!expandable || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        toggle()
      }

      return h(
        'div',
        { style: S.card, 'data-tool': toolName, 'data-state': state },
        h(
          'div',
          {
            style: S.row,
            className: 'dsh-mini-kit-row',
            'data-expandable': expandable ? '' : undefined,
            role: expandable ? 'button' : undefined,
            tabIndex: expandable ? 0 : undefined,
            'aria-expanded': expandable ? open : undefined,
            onClick: toggle,
            onKeyDown,
          },
          h('span', { style: S.leading }, glyph()),
          status === null ? null : h('span', { style: S.visuallyHidden }, status),
          h('span', { style: S.title }, title),
          summary === '' ? null : h('span', { style: S.separator, 'aria-hidden': true }),
          summary === '' ? null : h('span', { style: { ...S.summary, color: summaryColor } }, summary),
        ),
        open ? h('pre', { style: S.body, 'data-tool-output': '' }, output) : null,
      )
    }

    /**
     * Install the rows.
     *
     * @param {object} ctx - client root context.
     */
    function apply(ctx) {
      if (typeof document !== 'undefined' && document.getElementById(STYLE_ID) === null) {
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = STYLES
        document.head.appendChild(style)
        ctx.effect(() => () => {
          document.getElementById(STYLE_ID)?.remove()
        }, 'dsh-mini-kit: styles')
      }

      // `inject` hands the row the client context, which is how it reads the active
      // locale; registered slot props carry no `ctx`. Each registration is owned by
      // this fiber, so unloading the plugin removes both rows.
      for (const toolName of Object.keys(ROWS)) {
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
          {
            name: 'tool.call.toolview',
            key: toolName,
            inject: () => ({ ctx }),
          },
          MiniKitRow,
        ))
      }
    }

    exports.name = 'dsh-mini-kit'
    // Slots only: locale is read opportunistically through `ctx.get`, so a profile
    // without it still gets the rows.
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
