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
        // The navigation label is this page's own name, not the plugin's: the
        // plugin row is "Mini Kit" in both languages, while the page reads as a
        // plain noun in the user's language ("工具包"), matching the neighbouring
        // single-noun entries (Models, Plugins, Web search).
        'nav': '工具包',
        'page.lead': '这些开关立即生效，不需要重启应用。',
        'group.restart': '重启与接力',
        'restart.enabled': '允许重启',
        'restart.enabledHint': '关掉后 Agent 的工具和 /restart 指令都不再动手，对话里也不再列出这个工具。',
        'resume.enabled': '重启后自动继续',
        'resume.enabledHint': '把重启前正在跑的会话接着喂一句「继续」。关掉则只记录，不自动发话。',
        'resume.prompt': '「继续」说什么',
        'resume.delay': '等待多久再继续',
        'quiet.wait': '等当前这轮结束的上限',
        'group.sessions': '会话总览',
        'sessions.enabled': '允许查看正在运行的会话',
        'sessions.enabledHint': '关掉后 Agent 看不到这个工具。反正只是读，关掉通常是为了省提示词。',
        'group.snapshots': '会话存档备份',
        'snapshots.enabled': '自动备份',
        'snapshots.enabledHint': '按下面的间隔复制一份会话存档，就地滚动保留。',
        'snapshots.first': '首次备份延迟',
        'snapshots.interval': '备份间隔',
        'snapshots.keep': '保留份数',
        'snapshots.budget': '单次时间预算',
        'snapshots.content': '连内容一起拷',
        'snapshots.contentHint': '关掉只记文件清单，占空间极小，但不能直接拿来还原。',
        'group.workspacePresets': '工作区默认预设',
        'workspacePresets.hint': '在这里给工作区挑一个 Agent 预设；之后在该工作区新建会话时自动选它。留空则跟随全局默认。',
        'workspacePresets.empty': '还没有登记任何工作区。',
        'workspacePresets.followGlobal': '跟随全局默认',
        'workspacePresets.noPresets': '当前没有可用的 Agent 预设。',
        'workspacePresets.loading': '正在读取工作区与预设…',
        'workspacePresets.explicit': '你在新建会话时手动选的预设优先，这里只是默认。',
        'unit.minutes': '分钟',
        'unit.seconds': '秒',
        'unit.copies': '份',
        'state.loading': '正在读取配置…',
        'state.unavailable': '当前 profile 不接受写入，只能看不能改。',
        'state.noForms': '这个 profile 没有加载设置服务，工具包这一页暂时无法读取配置。',
        'save.failed': '这一项没能写进去，值已回滚。',
        'in.restart': '重启时会等',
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
        'nav': 'Mini Kit',
        'page.lead': 'These switches take effect immediately; no restart needed.',
        'group.restart': 'Restart and resume',
        'restart.enabled': 'Allow restarting',
        'restart.enabledHint': 'Off withdraws the agent tool and refuses /restart. The tool also stops being listed.',
        'resume.enabled': 'Continue sessions after a restart',
        'resume.enabledHint': 'Hand each interrupted session a short "continue". Off records them without speaking.',
        'resume.prompt': 'What "continue" says',
        'resume.delay': 'Wait before continuing',
        'quiet.wait': 'Cap on waiting for the current turn',
        'group.sessions': 'Session overview',
        'sessions.enabled': 'Allow listing running sessions',
        'sessions.enabledHint': 'Off hides the tool from the agent. Read-only, so this is usually about prompt weight.',
        'group.snapshots': 'Session-store backups',
        'snapshots.enabled': 'Automatic backups',
        'snapshots.enabledHint': 'Copy the session store on the interval below and keep a rolling set.',
        'snapshots.first': 'Delay before the first backup',
        'snapshots.interval': 'Interval between backups',
        'snapshots.keep': 'Copies to keep',
        'snapshots.budget': 'Time budget per run',
        'snapshots.content': 'Copy content',
        'snapshots.contentHint': 'Off records only the file list: tiny, but not directly restorable.',
        'group.workspacePresets': 'Workspace default preset',
        'workspacePresets.hint': 'Pick an agent preset per workspace; new sessions started there select it automatically. Leave it on the global default to follow the deployment.',
        'workspacePresets.empty': 'No workspace is registered yet.',
        'workspacePresets.followGlobal': 'Follow the global default',
        'workspacePresets.noPresets': 'No agent preset is available.',
        'workspacePresets.loading': 'Reading workspaces and presets…',
        'workspacePresets.explicit': 'A preset you pick in the new-session chip still wins; this is only the starting point.',
        'unit.minutes': 'min',
        'unit.seconds': 's',
        'unit.copies': 'copies',
        'state.loading': 'Reading configuration…',
        'state.unavailable': 'This profile does not accept writes; values are read-only here.',
        'state.noForms': 'This profile loads no settings service, so the kit cannot read its configuration here.',
        'save.failed': 'That value was not accepted and has been rolled back.',
        'in.restart': 'A restart waits',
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

    /**
     * Copy the active language's dictionary entries into one table.
     *
     * The locale service is read through {@link service} because it is not in this
     * plugin's `inject`: a `ctx.locale` property read would throw and take the row
     * (and the Settings panel) down with it. A profile without a locale service
     * falls back to English, which is the same choice the host makes for text it
     * cannot translate.
     *
     * @param {object} ctx client context
     * @returns {(key: string) => string}
     */
    function translator(ctx) {
      let lang = 'en'
      try {
        const active = String(service(ctx, 'locale')?.getSnapshot?.().active ?? '')
        if (active.toLowerCase().startsWith('zh')) lang = 'zh'
      } catch {
        // A missing or unhealthy locale service is not a reason to lose the page.
      }
      return (key) => DICT[lang]?.[key] ?? DICT.en[key] ?? key
    }

    /** Subscribe a component to a snapshot face without React-specific helpers. */
    function useSnapshot(source) {
      const [snapshot, setSnapshot] = React.useState(() => source.getSnapshot())
      React.useEffect(() => {
        // Re-read once on mount: the source may have advanced between the initial
        // `useState` and this subscription.
        setSnapshot(source.getSnapshot())
        return source.subscribe(() => setSnapshot(source.getSnapshot()))
      }, [source])
      return snapshot
    }

    /**
     * Read one service without declaring it in `inject`.
     *
     * Load-bearing: cordis gates service access on the declaring plugin's
     * `inject` list, and a bare `ctx.someService` on a service this plugin did
     * not inject THROWS (`cannot get property "x" without inject`). This plugin
     * injects `slots` only, so every optional dependency here — the settings
     * forms, the Remote namespaces, the locale — must be read through `get`
     * with `strict: false`, which is the documented way to ask "is it there?"
     * without making it required.
     *
     * A Remote namespace is a SERVICE in its own right (`remote.workspace`), not
     * a property of a `remote` service: `ctx.get('remote').workspace` throws the
     * same gate error, which is exactly how this page was blanked once. Always
     * pass the full dotted name here.
     *
     * @param {object} ctx client context
     * @param {string} name service name, dots included
     * @returns {any} the service, or undefined when this profile has none
     */
    function service(ctx, name) {
      try {
        return ctx.get?.(name, false)
      } catch {
        return undefined
      }
    }

    /** A source that is always empty, so a missing service can still be a hook. */
    const EMPTY_SOURCE = {
      getSnapshot: () => ({ items: [], phase: 'ready', state: 'idle', error: null }),
      subscribe: () => () => {},
    }

    /**
     * Read one Remote method once and keep the answer.
     *
     * The namespace is resolved by its full service key (`remote:agentPresets`),
     * because that is the unit cordis gates; the namespace object itself is what
     * carries the generated methods. Cordis 4.3 still normalizes the older
     * dotted spelling, but the colon form is the one that survives.
     *
     * @param {object} ctx client context
     * @param {string} namespace full service key of the Remote namespace
     * @param {string} method method on it
     * @returns {{ status: string, value?: unknown, error?: string }}
     */
    function useRemoteRead(ctx, namespace, method) {
      const [result, setResult] = React.useState({ status: 'loading' })
      React.useEffect(() => {
        let live = true
        try {
          const remote = service(ctx, namespace)
          if (remote === undefined || typeof remote[method] !== 'function') {
            setResult({ status: 'unavailable' })
            return () => { live = false }
          }
          remote[method]().then(
            (answer) => {
              if (!live) return
              if (answer?.ok === true) setResult({ status: 'ready', value: answer.value })
              else setResult({ status: 'error', error: answer?.error?.message ?? 'failed' })
            },
            (error) => { if (live) setResult({ status: 'error', error: String(error?.message ?? error) }) },
          )
        } catch (error) {
          // A gated or hostile namespace must degrade to "unavailable", never
          // escape the effect: an exception here blanks the whole settings entry.
          setResult({ status: 'unavailable' })
        }
        return () => { live = false }
        // The namespace and method are the whole dependency; both are literals here.
      }, [namespace, method])
      return result
    }

    /**
     * One switch, built here rather than copied from a host primitive.
     *
     * A plugin must not import the host's component library: those modules are
     * not part of the browser module table, and their markup changes without
     * notice. The behaviour users rely on is kept — a real button with
     * `role="switch"`, `aria-checked`, a disabled state, and keyboard activation.
     *
     * @param {object} props label, checked, disabled, and the change handler
     * @returns {object} the switch element
     */
    function Switch({ label, checked, disabled, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        className: 'dsh-mini-kit-switch',
        disabled: disabled === true,
        onClick: () => { if (disabled !== true) onChange(!checked) },
      }, h('span', { className: 'dsh-mini-kit-knob', 'aria-hidden': true }))
    }

    /**
     * One labelled field.
     *
     * @param {object} props title, hint, and the control element
     * @returns {object} the field row
     */
    function Field({ title, hint, children }) {
      return h(
        'div',
        { className: 'dsh-mini-kit-field' },
        h('div', { className: 'dsh-mini-kit-field-text' },
          h('div', { className: 'dsh-mini-kit-field-title' }, title),
          hint === undefined ? null : h('div', { className: 'dsh-mini-kit-field-hint' }, hint)),
        h('div', { className: 'dsh-mini-kit-controls' }, children),
      )
    }

    /** A whole-number input that only writes when the value is usable. */
    function NumberInput({ value, min, max, disabled, onCommit, wide }) {
      const [draft, setDraft] = React.useState(String(value))
      React.useEffect(() => { setDraft(String(value)) }, [value])
      // The committed value comes from the input element, not from the state copy:
      // a commit can fire in the same tick as the keystroke that changed it, and
      // the state read would still see the previous render's text.
      const commit = (raw) => {
        const parsed = Number(raw)
        // A cleared or absurd field keeps the stored value rather than writing NaN
        // or zero; the user's typing stays visible so they can correct it.
        if (raw === '' || !Number.isFinite(parsed) || parsed < min) return
        onCommit(Math.min(Math.round(parsed), max))
      }
      return h('input', {
        className: 'dsh-mini-kit-input',
        type: 'number',
        inputMode: 'numeric',
        min,
        max,
        value: draft,
        disabled: disabled === true,
        'data-wide': wide === true ? '' : undefined,
        onChange: (event) => { setDraft(event.target.value) },
        onBlur: (event) => { commit(event.target.value) },
        onKeyDown: (event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          commit(event.target.value)
        },
      })
    }

    /** A one-line text input that writes on blur or Enter. */
    function TextInput({ value, disabled, onCommit, wide }) {
      const [draft, setDraft] = React.useState(value)
      React.useEffect(() => { setDraft(value) }, [value])
      const commit = (raw) => {
        const next = String(raw ?? '').trim()
        if (next === '' || next === value) return
        onCommit(next)
      }
      return h('input', {
        className: 'dsh-mini-kit-input',
        type: 'text',
        value: draft,
        disabled: disabled === true,
        'data-wide': wide === true ? '' : undefined,
        onChange: (event) => { setDraft(event.target.value) },
        onBlur: (event) => { commit(event.target.value) },
        onKeyDown: (event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          commit(event.target.value)
        },
      })
    }

    /**
     * A `<select>` that writes on change.
     *
     * Native select rather than a custom listbox: the options are a short flat
     * list of names, keyboard behaviour and screen-reader semantics come free,
     * and nothing here needs the host's component library (which a plugin must
     * not import).
     *
     * @param {object} props value, options, disabled, and the change handler
     * @returns {object} the select element
     */
    function Select({ label, value, options, disabled, onChange }) {
      return h('select', {
        className: 'dsh-mini-kit-select',
        value,
        disabled: disabled === true,
        'aria-label': label,
        onChange: (event) => { onChange(event.target.value) },
      }, options.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
    }

    /**
     * The Mini Kit Settings page.
     *
     * Reads and writes the plugin's own config row through the settings domain's
     * `configForms`, the documented transport: `get(entryId)` gives the accepted
     * values plus a revision-fenced writer, and every field this plugin declares
     * is `volatile`, so a write lands in the running process instead of asking
     * for a restart.
     *
     * The service is read through {@link service} rather than `ctx.configForms`
     * because this plugin injects `slots` only; a bare property access on an
     * uninjected service throws and would blank the whole panel.
     *
     * @param {object} props injected by the registration
     * @returns {object} the page
     */
    function SettingsPage({ ctx }) {
      const t = translator(ctx)
      const forms = service(ctx, 'configForms')
      if (forms === undefined) {
        // No settings domain: say so instead of rendering an empty column that
        // looks like a bug.
        return h('div', { className: 'dsh-mini-kit-page' },
          h('p', { className: 'dsh-mini-kit-dim' }, t('state.noForms')))
      }
      const form = forms.get('dsh-mini-kit')
      const state = useSnapshot(form)
      const [failure, setFailure] = React.useState(false)
      const value = state.value
      const ready = state.status === 'ready' && value !== undefined
      const disabled = !ready || !state.writable

      /**
       * Write a field, surfacing a refusal in the page's one note.
       *
       * @param {string} field config key
       * @param {unknown} next new value
       */
      const set = (field, next) => {
        form.set(field, next).then(
          (ok) => { setFailure(ok !== true) },
          () => { setFailure(true) },
        )
      }

      /**
       * Apply one path-addressed mutation — the only way to edit one entry of the
       * `workspacePresets` dictionary without restating its siblings.
       *
       * @param {readonly object[]} ops path operations
       */
      const mutate = (ops) => {
        form.mutate(ops).then(
          (ok) => { setFailure(ok !== true) },
          () => { setFailure(true) },
        )
      }

      if (!ready) {
        return h('div', { className: 'dsh-mini-kit-page' },
          h('p', { className: 'dsh-mini-kit-dim' },
            state.status === 'unavailable' ? t('state.unavailable') : t('state.loading')))
      }

      return h('div', { className: 'dsh-mini-kit-page' },
        h('p', { className: 'dsh-mini-kit-lead' }, t('page.lead')),
        failure ? h('p', { className: 'dsh-mini-kit-note' }, t('save.failed')) : null,

        h('section', { className: 'dsh-mini-kit-group' },
          h('h3', { className: 'dsh-mini-kit-group-title' }, t('group.restart')),
          h(Field, {
            title: t('restart.enabled'),
            hint: t('restart.enabledHint'),
          }, h(Switch, {
            label: t('restart.enabled'),
            checked: value.restartEnabled !== false,
            disabled,
            onChange: (next) => { set('restartEnabled', next) },
          })),
          h(Field, {
            title: t('resume.enabled'),
            hint: t('resume.enabledHint'),
          }, h(Switch, {
            label: t('resume.enabled'),
            checked: value.autoResume !== false,
            disabled: disabled || value.restartEnabled === false,
            onChange: (next) => { set('autoResume', next) },
          })),
          h(Field, { title: t('resume.prompt') }, h(TextInput, {
            value: String(value.resumePrompt ?? ''),
            disabled: disabled || value.autoResume === false,
            wide: true,
            onCommit: (next) => { set('resumePrompt', next) },
          })),
          h(Field, { title: t('resume.delay') },
            h(NumberInput, {
              value: Math.round(Number(value.resumeDelayMs ?? 0) / 1000),
              min: 0,
              max: 600,
              disabled: disabled || value.autoResume === false,
              onCommit: (next) => { set('resumeDelayMs', next * 1000) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.seconds'))),
          h(Field, { title: t('quiet.wait') },
            h(NumberInput, {
              value: Math.round(Number(value.quietWaitMs ?? 0) / 1000),
              min: 5,
              max: 3600,
              disabled,
              onCommit: (next) => { set('quietWaitMs', next * 1000) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.seconds')))),

        h('section', { className: 'dsh-mini-kit-group' },
          h('h3', { className: 'dsh-mini-kit-group-title' }, t('group.sessions')),
          h(Field, {
            title: t('sessions.enabled'),
            hint: t('sessions.enabledHint'),
          }, h(Switch, {
            label: t('sessions.enabled'),
            checked: value.listSessionsEnabled !== false,
            disabled,
            onChange: (next) => { set('listSessionsEnabled', next) },
          }))),

        h('section', { className: 'dsh-mini-kit-group' },
          h('h3', { className: 'dsh-mini-kit-group-title' }, t('group.snapshots')),
          h(Field, {
            title: t('snapshots.enabled'),
            hint: t('snapshots.enabledHint'),
          }, h(Switch, {
            label: t('snapshots.enabled'),
            checked: value.snapshotEnabled !== false,
            disabled,
            onChange: (next) => { set('snapshotEnabled', next) },
          })),
          h(Field, { title: t('snapshots.interval') },
            h(NumberInput, {
              value: Math.round(Number(value.snapshotIntervalMs ?? 0) / 60000),
              min: 1,
              max: 1440,
              disabled: disabled || value.snapshotEnabled === false,
              onCommit: (next) => { set('snapshotIntervalMs', next * 60000) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.minutes'))),
          h(Field, { title: t('snapshots.first') },
            h(NumberInput, {
              value: Math.round(Number(value.snapshotInitialDelayMs ?? 0) / 60000),
              min: 0,
              max: 1440,
              disabled: disabled || value.snapshotEnabled === false,
              onCommit: (next) => { set('snapshotInitialDelayMs', next * 60000) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.minutes'))),
          h(Field, { title: t('snapshots.keep') },
            h(NumberInput, {
              value: Number(value.snapshotKeep ?? 1),
              min: 1,
              max: 100,
              disabled: disabled || value.snapshotEnabled === false,
              onCommit: (next) => { set('snapshotKeep', next) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.copies'))),
          h(Field, { title: t('snapshots.budget') },
            h(NumberInput, {
              value: Math.round(Number(value.snapshotBudgetMs ?? 0) / 1000),
              min: 5,
              max: 3600,
              disabled: disabled || value.snapshotEnabled === false,
              onCommit: (next) => { set('snapshotBudgetMs', next * 1000) },
            }),
            h('span', { className: 'dsh-mini-kit-unit' }, t('unit.seconds'))),
          h(Field, {
            title: t('snapshots.content'),
            hint: t('snapshots.contentHint'),
          }, h(Switch, {
            label: t('snapshots.content'),
            checked: value.snapshotCopyContent !== false,
            disabled: disabled || value.snapshotEnabled === false,
            onChange: (next) => { set('snapshotCopyContent', next) },
          }))),

        h(WorkspacePresetsSection, { ctx, value, disabled, t, mutate }),
      )
    }

    /**
     * Per-Workspace default presets.
     *
     * Two independent reads feed one list: the Workspace registry (which
     * Workspaces exist) and the Agent-preset roster (what may be chosen). Both
     * are optional services, so each failure is explained in place instead of
     * collapsing the page — a deployment with no presets is a valid deployment,
     * and the rest of this page still works there.
     *
     * The Workspace list comes from the `workspaces` Client service's own
     * snapshot (`list`), not from the `remote.workspace` namespace: the service
     * is already maintained by its owner, keeps its subscription alive across
     * the page's lifetime, and needs no Remote round trip of our own.
     *
     * @param {object} props config value, edit gate, copy, and the mutation writer
     * @returns {object} the section
     */
    function WorkspacePresetsSection({ ctx, value, disabled, t, mutate }) {
      const workspaceService = service(ctx, 'workspaces')
      const workspaceState = useSnapshot(workspaceService?.list ?? EMPTY_SOURCE)
      const presets = useRemoteRead(ctx, 'remote:agentPresets', 'list')
      const mapping = value.workspacePresets !== null && typeof value.workspacePresets === 'object'
        && !Array.isArray(value.workspacePresets) ? value.workspacePresets : {}

      /** @type {Array<{ value: string, label: string }>} */
      const options = [{ value: '', label: t('workspacePresets.followGlobal') }]
      for (const preset of presets.value?.presets ?? []) {
        // A broken preset cannot compose a Session, so offering it would only
        // defer the discovery of that to a failed creation.
        if (preset.broken !== undefined) continue
        options.push({ value: preset.id, label: preset.name ?? preset.id })
      }

      const rows = workspaceService === undefined ? [] : (workspaceState.items ?? [])
      const ready = workspaceService === undefined || workspaceState.phase === 'ready'

      return h('section', { className: 'dsh-mini-kit-group' },
        h('h3', { className: 'dsh-mini-kit-group-title' }, t('group.workspacePresets')),
        h('p', { className: 'dsh-mini-kit-field-hint' }, t('workspacePresets.hint')),
        !ready
          ? h('p', { className: 'dsh-mini-kit-dim' }, t('workspacePresets.loading'))
          : rows.length === 0
            ? h('p', { className: 'dsh-mini-kit-dim' }, t('workspacePresets.empty'))
            : rows.map((workspace) => h('div', {
              key: String(workspace.workspaceId),
              className: 'dsh-mini-kit-field',
            },
            h('div', { className: 'dsh-mini-kit-field-text' },
              h('div', { className: 'dsh-mini-kit-field-title' }, workspace.title || String(workspace.path ?? '')),
              h('div', { className: 'dsh-mini-kit-workspace-path' }, String(workspace.path ?? ''))),
            h('div', { className: 'dsh-mini-kit-controls' },
              options.length <= 1
                ? h('span', { className: 'dsh-mini-kit-unit' }, t('workspacePresets.noPresets'))
                : h(Select, {
                  label: workspace.title || String(workspace.path ?? ''),
                  // An unknown id (a preset that was removed) shows as "follow the
                  // default" rather than an empty box; the stored value is only
                  // rewritten when the user picks something.
                  value: options.some((option) => option.value === mapping[String(workspace.workspaceId)])
                    ? mapping[String(workspace.workspaceId)]
                    : '',
                  options,
                  disabled: disabled || options.length <= 1,
                  onChange: (next) => {
                    // One path op rather than a whole-object set: two Workspaces
                    // edited in quick succession must not clobber each other, and
                    // `unset` is what lets a row go back to the global default.
                    const path = ['workspacePresets', String(workspace.workspaceId)]
                    mutate(next === ''
                      ? [{ op: 'unset', path }]
                      : [{ op: 'set', path, value: next }])
                  },
                })),
          )),
        h('p', { className: 'dsh-mini-kit-field-hint' }, t('workspacePresets.explicit')),
      )
    }

    /** Hover tint and the Settings page need a stylesheet; inline styles cannot express either. */
    const STYLE_ID = 'dsh-mini-kit-style'
    const STYLES = `
.dsh-mini-kit-row[data-expandable] { cursor: pointer; }
@media (hover: hover) { .dsh-mini-kit-row:hover { color: var(--dsw-alias-label-secondary); } }
.dsh-mini-kit-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 4px; }
@media (prefers-reduced-motion: reduce) { .dsh-mini-kit-row { transition: none; } }

/* Settings page: one column of labelled groups, matching the General page's rhythm. */
.dsh-mini-kit-page { display: flex; flex-direction: column; gap: 28px; padding: 4px 0 24px; }
.dsh-mini-kit-lead { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-mini-kit-group { display: flex; flex-direction: column; }
.dsh-mini-kit-group-title {
  margin: 0 0 4px; font-size: 13px; font-weight: 600; line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.dsh-mini-kit-field {
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
  padding: 14px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dsh-mini-kit-field:last-child { border-bottom: none; }
.dsh-mini-kit-field-text { min-width: 0; }
.dsh-mini-kit-field-title { font-size: 14px; line-height: 20px; }
.dsh-mini-kit-field-hint { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-mini-kit-controls { display: flex; align-items: center; gap: 8px; flex: none; }
.dsh-mini-kit-input {
  box-sizing: border-box; width: 96px; padding: 4px 8px; font: inherit; font-size: 13px;
  color: var(--dsw-alias-label-primary); background: transparent;
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px;
}
.dsh-mini-kit-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-mini-kit-input[data-wide] { width: 260px; }
.dsh-mini-kit-unit { color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
.dsh-mini-kit-select {
  box-sizing: border-box; max-width: 220px; padding: 4px 8px; font: inherit; font-size: 13px;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base, transparent);
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px;
}
.dsh-mini-kit-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-mini-kit-select:disabled { opacity: 0.55; }
.dsh-mini-kit-workspace-path {
  margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 420px;
}
.dsh-mini-kit-switch {
  position: relative; flex: none; width: 36px; height: 20px; padding: 0; cursor: pointer;
  background: var(--dsw-alias-border-l2); border: none; border-radius: 999px;
  transition: background 120ms ease;
}
.dsh-mini-kit-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.dsh-mini-kit-switch:disabled { opacity: 0.45; cursor: default; }
.dsh-mini-kit-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-mini-kit-knob {
  position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--dsw-alias-bg-base, #fff); transition: transform 120ms ease;
}
.dsh-mini-kit-switch[aria-checked="true"] .dsh-mini-kit-knob { transform: translateX(16px); }
.dsh-mini-kit-note { margin: 0; color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 18px; }
.dsh-mini-kit-dim { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
@media (prefers-reduced-motion: reduce) { .dsh-mini-kit-switch, .dsh-mini-kit-knob { transition: none; } }
`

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

    /**
     * One transcript row for either tool.
     *
     * @param {object} props - keyed tool-call owner props plus the injected `ctx`.
     * @returns {object} the row element.
     */
    function MiniKitRow(props) {
      const { toolName, block, ctx } = props
      const copy = ROWS[toolName] ?? { title: null, description: null }
      const state = stateOf(block)
      const output = resultText(block)
      const useDisclosure = typeof props.useDisclosure === 'function' ? props.useDisclosure : useOwnDisclosure
      const disclosure = useDisclosure()
      const expandable = output !== null
      const open = disclosure.expanded && expandable

      // One language decision for the whole bundle; the page uses the same one.
      const text = translator(ctx)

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
     * Install the rows and the Settings page.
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

      // The navigation entry is registered only once the settings domain is served,
      // so a lite composition without `configForms` simply has no page instead of a
      // page that throws on its first read. The read goes through `service()` for the
      // reason documented there: this plugin injects `slots` only.
      if (service(ctx, 'configForms') === undefined) return
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'dsh-mini-kit',
        // After Appearance (10), the composer rows (11) and Plugins (15); well before
        // the version row at 100.
        order: 40,
        label: () => translator(ctx)('nav'),
        inject: () => ({ ctx }),
      }, SettingsPage))
    }

    exports.name = 'dsh-mini-kit'
    // Slots is the only hard dependency: the locale and the configuration forms are
    // both read opportunistically through `ctx.get`, so a profile without either
    // still gets the tool rows and simply loses the translated copy or the page.
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
