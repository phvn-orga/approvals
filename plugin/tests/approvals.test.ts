import { expect, mock, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import {
  KEEP_MS,
  REQUESTS_KEEP,
  absolutePath,
  answerIn,
  answerPrompt,
  answered,
  applyCall,
  callFrom,
  hrefOf,
  linkLabel,
  listText,
  noteContext,
  notedIn,
  requestFromSaved,
  requestsNoted,
  typedFrom,
} from '../hooks/rules'
import type { ApprovalLink, ApprovalRequest } from '../types'

const NOW = 1_800_000_000_000
const CWD = '/work/repo'
const TOOL = 'mcp__approvals__request_approval'
const NOTES = '/work/repo/notes.md'

const file = (path: string): ApprovalLink => ({ kind: 'file', path })
const page = (url: string): ApprovalLink => ({ kind: 'url', url })
const request = (id: number, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id,
  action: `Do thing ${id}`,
  target: `acme/shop#${id}`,
  reason: 'decision',
  ifRefused: 'nothing changes',
  links: [],
  state: 'pending',
  askedAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  ...over,
})
const sent = (over: Record<string, unknown> = {}) => ({ action: 'Publish the notes', target: 'release v1', reason: 'voice', ifRefused: 'the release has no notes', links: ['notes.md'], ...over })

// ---- The tool's calls ----

const applied = (prev: ApprovalRequest[], input: unknown) => {
  const call = callFrom(input, CWD)
  if ('error' in call) throw new Error(call.error)
  return applyCall(prev, call, NOW)
}
const requestsAfter = (prev: ApprovalRequest[], input: unknown) => {
  const r = applied(prev, input)
  if ('error' in r) throw new Error(r.error)
  return r.requests
}

test('a new request takes the next number, its links read as files and pages', () => {
  const [, r] = requestsAfter([request(4, { state: 'refused' })], sent({ links: ['notes.md', 'https://ci.example/run/1'] }))
  expect(r).toEqual({
    id: 5,
    action: 'Publish the notes',
    target: 'release v1',
    reason: 'voice',
    ifRefused: 'the release has no notes',
    links: [file(NOTES), page('https://ci.example/run/1')],
    state: 'pending',
    askedAt: NOW,
    updatedAt: NOW,
  })
})

test('a new request that lacks a field is refused, saying which', () => {
  const error = (input: unknown) => {
    const r = callFrom(input, CWD)
    return 'error' in r ? r.error : null
  }
  expect(error({ action: 'Publish', reason: 'just in case', links: 'notes.md' })).toBe(
    'Missing or invalid target, ifRefused, reason (one of decision, voice, exposure, loss, result), links (a list of file paths and http(s) URLs). Nothing was saved.',
  )
  for (const links of [['javascript:alert(1)'], ['file:///etc/hosts'], [''], [3], ['https://ci.example/\u001b[2J']]) expect(error(sent({ links }))).toContain('links')
  expect(error({ withdraw: true })).toContain('id')
  expect(error({ id: 'two' })).toContain('id')
  expect(error(sent({ links: undefined }))).toBeNull()
})

test('an update keeps the fields it leaves out and makes a corrected request wait for the person again', () => {
  const prev = [request(1), request(2, { state: 'correcting', links: [file(NOTES)] })]
  expect(requestsAfter(prev, { id: 2, target: 'release v2' })).toEqual([prev[0], { ...prev[1], target: 'release v2', state: 'pending', updatedAt: NOW }])
  expect(requestsAfter(prev, { id: 2, withdraw: true })[1]).toMatchObject({ state: 'withdrawn' })
})

test('a closed or unknown request takes no update', () => {
  expect(applied([request(1, { state: 'approved' })], { id: 1, target: 'other' })).toMatchObject({ error: expect.stringContaining('already approved') })
  expect(applied([request(1)], { id: 7, withdraw: true })).toMatchObject({ error: expect.stringContaining('No request has the id 7') })
})

test('past the limit the oldest closed requests go, never an open one', () => {
  const full = Array.from({ length: REQUESTS_KEEP }, (_, i) => request(i + 1, { state: i === 1 ? 'refused' : 'pending' }))
  const once = requestsAfter(full, sent())
  expect(once).toHaveLength(REQUESTS_KEEP)
  expect(once.map(r => r.id)).not.toContain(2)
  expect(requestsAfter(once, sent())).toHaveLength(REQUESTS_KEEP + 1)
})

// ---- Links ----

test('a path is made absolute with the separators of its system', () => {
  expect(absolutePath('./docs/../a.md', CWD)).toBe('/work/repo/a.md')
  expect(absolutePath('../../../../a.md', CWD)).toBe('/a.md')
  expect(absolutePath('docs/a.md', 'C:\\work\\repo')).toBe('C:\\work\\repo\\docs\\a.md')
  expect(absolutePath('C:/work/./a.md', 'C:\\work')).toBe('C:\\work\\a.md')
  expect(absolutePath('..\\..\\..\\a.md', 'C:\\work')).toBe('C:\\a.md')
})

test('a file opens by its file: address, and shows by its folder and name', () => {
  expect(hrefOf(file('/work/été #1/a b.md'))).toBe('file:///work/%C3%A9t%C3%A9%20%231/a%20b.md')
  expect(hrefOf(file('C:\\work\\a b.md'))).toBe('file:///C:/work/a%20b.md')
  expect(hrefOf(page('https://ci.example/run/1?a=b'))).toBe('https://ci.example/run/1?a=b')
  expect(linkLabel(file('C:\\work\\repo\\notes.md'))).toBe('repo/notes.md')
  expect(linkLabel(page('https://ci.example/run/'))).toBe('ci.example/run')
})

// ---- Answers ----

test('an answer closes a request, a correction leaves it open, and what the person did not read is not approved', () => {
  const r = request(1)
  expect(answered(r, 'approve', NOW)).toEqual({ ...r, state: 'approved', updatedAt: NOW })
  expect(answered(r, 'refuse', NOW)?.state).toBe('refused')
  const correcting = answered(r, 'correct', NOW)!
  expect(correcting.state).toBe('correcting')
  expect(answered(correcting, 'approve', NOW)).toBeNull()
  expect(answered(correcting, 'refuse', NOW)?.state).toBe('refused')
  expect(answered(r, 'approve', NOW, r.updatedAt - 1)).toBeNull()
  expect(answered(request(1, { state: 'withdrawn' }), 'refuse', NOW)).toBeNull()
})

test("an answer's prompt names the action and its target, and is known again in a prompt that holds it", () => {
  const r = request(1, { links: [file(NOTES)] })
  expect(answerPrompt(r, 'approve')).toBe(`I approve request 1: Do thing 1 → acme/shop#1\nGo ahead.\nWhat I read: ${NOTES}`)
  expect(answerPrompt(r, 'refuse')).toContain('Do not do it. What you said would happen then: nothing changes')
  expect(answerPrompt(r, 'correct', ' shorter \n')).toContain('\n\nshorter\n\n')
  for (const answer of ['approve', 'correct', 'refuse'] as const) expect(answerIn(r, `a draft\n${answerPrompt(r, answer, 'x')}`)).toBe(answer)
  expect(answerIn(request(12), answerPrompt(r, 'approve'))).toBeNull()
  expect(answerIn(r, 'I approve request 1')).toBeNull()
})

test('what follows /approvals reads as an answer or says how to give one', () => {
  expect(typedFrom('  ')).toBeNull()
  expect(typedFrom('approve 2')).toEqual({ id: 2, answer: 'approve', text: '' })
  expect(typedFrom('Correct #12 make it\nshorter ')).toEqual({ id: 12, answer: 'correct', text: 'make it\nshorter' })
  // A remark on an approval or a refusal would be lost: it is told, not dropped.
  for (const args of ['approve', 'yes 2', 'correct 2', 'approve 2 but not the tag', 'refuse 2 too early']) expect(typedFrom(args)).toHaveProperty('error')
})

test('the list as text says what is asked, why and what to read, for the open requests alone', () => {
  const text = listText([request(1, { state: 'approved' }), request(2, { reason: 'loss', links: [file(NOTES)] }), request(3, { state: 'correcting' })])
  expect(text).toContain(`2. Do thing 2 → acme/shop#2\n   cannot be undone · if refused: nothing changes\n   ${NOTES}`)
  expect(text).toContain('waiting for the update')
  expect(text).not.toContain('Do thing 1')
  expect(listText([])).toBe('No request is waiting for your approval.')
})

// ---- Notes, in the forms Orca 1.4.321 sends ----

const markdownNote = (path: string) => `File: ${path}\nSource: markdown\n\nLine: 3\nExcerpt:\n> The release\nUser comment: "Shorter"`
const diffNote = (path: string) => `File: ${path}\nLines: 3-5\nUser comment: "Shorter"`
const pageNote = (url: string) => `## Design Feedback: /run/1\n\n**URL:** ${url}\n\n### 1. h1 "Run"\n**Intent:** change\n**Feedback:** Shorter`

test('the files and pages of notes are read, and a mere mention of a file is not a note', () => {
  expect(notedIn(`${markdownNote('docs/a.md')}\n\n${diffNote('b.ts')}`)).toEqual(['docs/a.md', 'b.ts'])
  expect(notedIn('File: a.md\nScope: file\nUser comment: "x"')).toEqual(['a.md'])
  expect(notedIn(pageNote('https://ci.example/run/1'))).toEqual(['https://ci.example/run/1'])
  // Notes on several pages quote each address as code.
  expect(notedIn('## Design Feedback across pages\n\n**URL:** `https://a.example/`\n\n**URL:** `https://b.example/`')).toEqual(['https://a.example/', 'https://b.example/'])
  expect(notedIn('File: a.md\nis the one to send')).toEqual([])
  expect(notedIn('**URL:** https://ci.example/run/1')).toEqual([])
})

test('a note is tied to the requests that link to its file, by the whole path first', () => {
  const list = [request(1, { links: [file('/work/repo/docs/a.md')] }), request(2, { links: [file('/work/docs/a.md')] }), request(3, { links: [file('/work/repo/docs/a.md')], state: 'approved' })]
  const ids = (prompt: string, cwd = CWD) => requestsNoted(list, prompt, cwd).map(r => r.id)
  expect(ids(markdownNote('docs/a.md'))).toEqual([1])
  expect(ids(markdownNote('/work/docs/a.md'))).toEqual([2])
  // From another folder than the session's, the end of the path tells: both end so.
  expect(ids(diffNote('docs/a.md'), '/elsewhere')).toEqual([1, 2])
  expect(ids(diffNote('ocs/a.md'))).toEqual([])
  expect(ids('docs/a.md looks good')).toEqual([])
})

test('on Windows a note matches whatever its separators and case', () => {
  const list = [request(1, { links: [file('C:\\Work\\repo\\docs\\a.md')] })]
  for (const path of ['docs/a.md', 'docs\\A.md', 'c:/work/repo/docs/a.md']) expect(requestsNoted(list, markdownNote(path), 'C:\\Work\\repo')).toHaveLength(1)
  expect(requestsNoted(list, markdownNote('repo/docs/a.md'), 'C:\\Work\\repo\\sub')).toHaveLength(1)
})

test('a note on the copy of a linked file is tied as one on the file, and no other file of that name', () => {
  const tied = (link: string, note: string, cwd = CWD) => requestsNoted([request(1, { links: [file(link)] })], markdownNote(note), cwd).length
  expect(tied('/tmp/x/a b.md', '.drafts/copy-of/tmp/x/a b.md')).toBe(1)
  expect(tied('/tmp/x/a.md', `${CWD}/.drafts/copy-of/tmp/x/a.md`)).toBe(1)
  for (const path of ['.drafts/copy-of/C/Temp/a.md', '.drafts\\copy-of\\c\\temp\\A.md']) expect(tied('C:\\Temp\\a.md', path, 'C:\\Work\\repo')).toBe(1)
  for (const path of ['.drafts/copy-of/tmp/y/a.md', '.drafts/copy-of/x/a.md', '.drafts/copy-of/a.md']) expect(tied('/tmp/x/a.md', path)).toBe(0)
  // A link to the copy itself, from the workspace's folder and from one below it.
  for (const cwd of [CWD, `${CWD}/sub`]) expect(tied(`${CWD}/.drafts/copy-of/tmp/x/a.md`, '.drafts/copy-of/tmp/x/a.md', cwd)).toBe(1)
})

test('the agent told of a note on a copy is sent to the original', () => {
  const requests = [request(1, { links: [file('/tmp/x/a.md'), file('/tmp/x/b.md')] })]
  expect(noteContext(requests, markdownNote('.drafts/copy-of/tmp/x/a.md'))).toContain('change the original, not the copy: /tmp/x/a.md.')
  expect(noteContext(requests, markdownNote('/tmp/x/a.md'))).not.toContain('copy')
})

test('a note on a page is tied by its address, which Orca sends without query and fragment', () => {
  const list = [request(1, { links: [page('https://ci.example/run/1/?tab=log#L3')] }), request(2, { links: [page('https://ci.example/run/2')] })]
  expect(requestsNoted(list, pageNote('https://ci.example/run/1'), CWD).map(r => r.id)).toEqual([1])
  expect(requestsNoted([request(1, { links: [file('/work/a b.html')] })], pageNote('file:///work/a%20b.html'), CWD)).toHaveLength(1)
})

test('a saved request reads back, and what does not read as one is dropped', () => {
  const r = request(1, { links: [file(NOTES), page('https://ci.example')] })
  expect(requestFromSaved(JSON.parse(JSON.stringify(r)))).toEqual(r)
  for (const bad of [null, 'x', { ...r, reason: 'why not' }, { ...r, links: ['notes.md'] }, { ...r, id: '1' }]) expect(requestFromSaved(bad)).toBeNull()
})

// ---- The hooks ----

// Stands for the engine beneath the mod: the session's id and folder, the
// files there, a store in memory, and the prompts the mod sends.
const engine = (on: any, opts: { store?: Record<string, unknown>; files?: string[] } = {}) => {
  // `refuse`: what the engine beneath, or a hook there, does with the next prompts; `box`: the prompt box's draft;
  // `hold`: a running turn, which a prompt of the mod's waits for.
  const at = { id: 's1', requests: [] as ApprovalRequest[], refuse: null as ((text: string) => { drop: string }) | null, box: '', hold: null as Promise<void> | null }
  const logged: string[] = []
  const submitted: { text: string; asUser?: boolean; context?: readonly string[] }[] = []
  const store: Record<string, unknown> = { ...opts.store }
  const files = opts.files ?? [NOTES]
  mock.session(on)
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }) as any)
  on('store.set', (_: any, e: any) => ((store[e.key] = e.value), { value: undefined }) as any)
  on('store.keys', () => ({ value: Object.keys(store) }) as any)
  on('store.delete', (_: any, e: any) => (delete store[e.key], { value: undefined }) as any)
  on('state.set', { plugin: 'approvals', key: 'requests' }, (_: any, e: any, next: any) => ((at.requests = e.value), next(e)))
  on('ui.log', (_: any, e: any) => (logged.push(e.text), { value: undefined }) as any)
  on('ui.focus', () => ({}) as any)
  on('prompt.read', () => ({ value: { text: at.box, cursor: 0 } }) as any)
  const clock = mock.clock(on, { now: NOW })
  on('session.id', () => ({ value: at.id }) as any)
  on('session.cwd', () => ({ value: CWD }) as any)
  // On Windows the engine puts these paths on the current drive (`D:\\work\\repo`) before it asks.
  on('fs.exists', (_: any, e: any) => ({ value: files.includes(e.path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')) }) as any)
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }) as any)
  on('tool.register', (_: any, e: any) => ({ value: { tool: `mcp__approvals__${e.name}` } }) as any)
  on('prompt.submit', async (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') await at.hold
    return at.refuse?.(e.text) ?? (submitted.push({ text: e.text, asUser: e.origin?.asUser, ...(e.context ? { context: e.context } : {}) }), { text: e.text })
  })
  const saved = () => (store['requests:s1'] as { requests: ApprovalRequest[] }).requests
  return { at, clock, logged, submitted, store, saved }
}

const start = ($: any) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true } as any)
const ask = ($: any, input: object, agentId?: string) => $.tool.call({ tool: TOOL, ...input, ...(agentId ? { agentId } : {}) } as any)
const prompt = ($: any, text: string, kind = 'composer') => $.prompt.submit({ text, origin: { kind }, wait: false } as any)
const command = async ($: any, args: string) => (await $.command.run({ command: 'approvals', args } as any)).text as string
const states = (requests: readonly ApprovalRequest[]) => requests.map(r => r.state)

const ROW = {
  plugin: 'approvals',
  component: 'AbovePrompt',
  surface: 'terminal',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 19 }, view: {} },
} as any

test('a request joins the list and the call returns at once, naming what still waits', async ($, on) => {
  const { at, submitted, saved } = engine(on)
  await start($)
  const r: any = await ask($, sent())
  expect(JSON.stringify(r)).toContain('Request 1 is in the list. Go on with what does not depend on it')
  expect(at.requests).toMatchObject([{ id: 1, state: 'pending', links: [file(NOTES)] }])
  expect(saved()).toEqual(at.requests)
  expect(submitted).toEqual([])
})

test('a link to a file that is not there, and a call from a subagent, save nothing', async ($, on) => {
  const { at } = engine(on)
  await start($)
  expect(JSON.stringify(await ask($, sent({ links: ['gone.md'] })))).toContain('/work/repo/gone.md')
  expect(JSON.stringify(await ask($, sent(), 'a1'))).toContain('main thread')
  expect(at.requests).toEqual([])
})

test('two requests at once are both kept, each with its number', async ($, on) => {
  const { saved } = engine(on)
  await start($)
  await Promise.all([ask($, sent({ target: 'a' })), ask($, sent({ target: 'b' }))])
  expect(saved().map(r => [r.id, r.target])).toEqual([[1, 'a'], [2, 'b']])
})

for (const surface of ['terminal', 'desktop', 'vscode', 'mobile']) {
  test(`the row shows each open request with what to read, and an answer takes it off (${surface})`, async ($, on) => {
    const { at, submitted } = engine(on)
    await start($)
    const b = await $.ui.mount({ ...ROW, surface })
    expect(await b.find({ type: 'Button' } as any)).toBeUndefined()
    await ask($, sent({ links: ['notes.md', 'https://ci.example/run/1'] }))
    await ask($, sent({ action: 'Delete the branch', target: 'old-api', reason: 'loss', links: [] }))
    const text = JSON.stringify(await b.drawn())
    for (const part of ['2 waiting for you', 'Publish the notes', 'release v1', 'in your name', 'the release has no notes', 'repo/notes.md', 'https://ci.example/run/1', 'cannot be undone']) expect(text).toContain(part)
    expect(text.includes('file:///work/repo/notes.md')).toBe(surface === 'terminal')
    await b.press({ key: 'approval-approve-1' } as any)
    expect(states(at.requests)).toEqual(['approved', 'pending'])
    expect(submitted).toEqual([{ text: answerPrompt(at.requests[0]!, 'approve'), asUser: true }])
    await b.press({ key: 'approval-refuse-2' } as any)
    expect(states(at.requests)).toEqual(['approved', 'refused'])
    expect(await b.find({ type: 'Button' } as any)).toBeUndefined()
    await b.unmount()
  })
}

test('a correction goes to the agent, and the request cannot be approved until it is updated', async ($, on) => {
  const { at, submitted } = engine(on)
  await start($)
  await ask($, sent())
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approval-correct-1' } as any)
  await b.input({ key: 'approval-correction-input', text: 'shorter' } as any)
  expect(submitted[0]?.text).toContain('I want a change to request 1: Publish the notes → release v1\n\nshorter')
  expect(states(at.requests)).toEqual(['correcting'])
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  expect(await b.find({ type: 'Button', key: 'approval-approve-1' } as any)).toBeUndefined()
  await ask($, { id: 1 })
  expect(await b.find({ type: 'Button', key: 'approval-approve-1' } as any)).toBeDefined()
  await b.unmount()
})

test('a control character in a request does not take the row away', async ($, on) => {
  engine(on)
  await start($)
  await ask($, sent({ action: 'Publish\u001b[2J the notes', target: 'release\u0007 v1' }))
  const b = await $.ui.mount(ROW)
  expect(await b.find({ type: 'Button', key: 'approval-approve-1' } as any)).toBeDefined()
  await b.unmount()
})

test('answering a request leaves open the correction typed for another', async ($, on) => {
  engine(on)
  await start($)
  await ask($, sent())
  await ask($, sent({ target: 'b' }))
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approval-correct-1' } as any)
  await b.press({ key: 'approval-approve-2' } as any)
  expect(await b.find({ type: 'Input' } as any)).toBeDefined()
  await b.unmount()
})

test('an empty correction cancels it', async ($, on) => {
  const { at, submitted } = engine(on)
  await start($)
  await ask($, sent())
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approval-correct-1' } as any)
  await b.input({ key: 'approval-correction-input', text: '  ' } as any)
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  expect(states(at.requests)).toEqual(['pending'])
  expect(submitted).toEqual([])
  await b.unmount()
})

test('folded, the list is one line, and opens again', async ($, on) => {
  engine(on)
  await start($)
  await ask($, sent())
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approvals-fold' } as any)
  expect((await b.find({ type: 'Button', key: 'approvals-open' } as any))?.text).toContain('1 waiting for you · Publish the notes')
  expect(await b.find({ type: 'Button', key: 'approval-approve-1' } as any)).toBeUndefined()
  await b.press({ key: 'approvals-open' } as any)
  expect(await b.find({ type: 'Button', key: 'approval-approve-1' } as any)).toBeDefined()
  await b.unmount()
})

test('/approvals lists the requests and answers one by its number', async ($, on) => {
  const { at, clock, submitted } = engine(on)
  await start($)
  await ask($, sent())
  expect(await command($, '')).toContain('1. Publish the notes → release v1')
  expect(await command($, 'approve 3')).toBe('No request 3 is waiting.')
  expect(await command($, 'correct 1 shorter')).toContain('Correction sent for request 1')
  await clock.advance(1)
  expect(await command($, 'approve 1')).toContain('cannot be approved yet')
  expect(await command($, 'refuse 1')).toContain('Refused request 1')
  await clock.advance(1)
  expect(states(at.requests)).toEqual(['refused'])
  expect(submitted.map(s => s.text.split('\n')[0])).toEqual(['I want a change to request 1: Publish the notes → release v1', 'I refuse request 1: Publish the notes → release v1'])
})

// Another mod, which answers through the noun.
const caller: Plugin = {
  name: 'caller',
  register: on => {
    on('command.run', { command: 'answer' }, async ($, e) => ({ text: String(await $.approvals.answer(JSON.parse(e.args))) }))
  },
}

test('another mod answers through $.approvals, and is told when the request does not take it', { plugins: [caller] }, async ($, on) => {
  const { at, clock, submitted } = engine(on)
  await start($)
  await ask($, sent())
  const answer = async (given: object) => {
    const { text } = await $.command.run({ command: 'answer', args: JSON.stringify(given) } as any)
    await clock.advance(1)
    return text
  }
  expect(await answer({ id: 2, answer: 'approve' })).toBe('false')
  expect(await answer({ id: 1, answer: 'correct', text: ' ' })).toBe('false')
  expect(await answer({ id: 1, answer: 'approve', updatedAt: NOW - 1 })).toBe('false')
  expect(await answer({ id: 1, answer: 'approved' })).toBe('false')
  expect(submitted).toEqual([])
  expect(await answer({ id: 1, answer: 'approve', updatedAt: at.requests[0]?.updatedAt })).toBe('true')
  expect(submitted).toMatchObject([{ asUser: true }])
  expect(states(at.requests)).toEqual(['approved'])
  expect(await answer({ id: 1, answer: 'refuse' })).toBe('false')
})

test('an answer whose prompt is refused leaves the request waiting, and says so with its text', async ($, on) => {
  const { at, logged, saved } = engine(on)
  await start($)
  await ask($, sent())
  at.refuse = () => ({ drop: 'a Stop stands' })
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approval-correct-1' } as any)
  await b.input({ key: 'approval-correction-input', text: 'shorter' } as any)
  expect(states(at.requests)).toEqual(['pending'])
  expect(states(saved())).toEqual(['pending'])
  expect(logged).toEqual(['approvals: the answer to request 1: Publish the notes → release v1 was not sent (a Stop stands): shorter'])
  await b.unmount()
})

test('an answer given back in the prompt box closes the request once the person sends it', async ($, on) => {
  const { at, logged } = engine(on)
  await start($)
  await ask($, sent())
  at.refuse = text => ((at.box = text), { drop: 'a task is due' })
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'approval-approve-1' } as any)
  expect(states(at.requests)).toEqual(['pending'])
  expect(logged).toEqual([])
  at.refuse = null
  // The same words from another session are not the person's.
  await prompt($, at.box, 'peer')
  expect(states(at.requests)).toEqual(['pending'])
  await prompt($, at.box)
  expect(states(at.requests)).toEqual(['approved'])
  await b.unmount()
})

test('an answer that waits for the running turn is saved as still waiting, in case the session ends first', async ($, on) => {
  const { at, clock, saved } = engine(on)
  await start($)
  await ask($, sent())
  let end = () => {}
  at.hold = new Promise(resolve => (end = resolve))
  await command($, 'approve 1')
  void clock.advance(1)
  expect(states(at.requests)).toEqual(['approved'])
  await ask($, sent({ target: 'b' }))
  expect(states(saved())).toEqual(['pending', 'pending'])
  end()
  await clock.advance(1)
  expect(states(saved())).toEqual(['approved', 'pending'])
})

test('an update made before a correction reached the agent does not count as its answer', async ($, on) => {
  const { at, clock, saved } = engine(on)
  await start($)
  await ask($, sent())
  let end = () => {}
  at.hold = new Promise(resolve => (end = resolve))
  await command($, 'correct 1 shorter')
  await ask($, { id: 1, target: 'release v2' })
  expect(at.requests).toMatchObject([{ state: 'correcting', target: 'release v2' }])
  expect(saved()).toMatchObject([{ state: 'pending', target: 'release v2' }])
  end()
  await clock.advance(1)
  expect(states(saved())).toEqual(['correcting'])
  await ask($, { id: 1 })
  expect(states(at.requests)).toEqual(['pending'])
})

test('a request updated while its correction waited goes back to waiting when that one is refused', async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await ask($, sent())
  let end = () => {}
  at.hold = new Promise(resolve => (end = resolve))
  at.refuse = () => ({ drop: 'a Stop stands' })
  await command($, 'correct 1 shorter')
  await ask($, { id: 1, target: 'release v2' })
  end()
  await clock.advance(1)
  expect(at.requests).toMatchObject([{ state: 'pending', target: 'release v2' }])
})

test('two answers to one request, both refused, leave it as it was before the first', async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await ask($, sent())
  let end = () => {}
  at.hold = new Promise(resolve => (end = resolve))
  at.refuse = () => ({ drop: 'a Stop stands' })
  await command($, 'correct 1 shorter')
  await command($, 'refuse 1')
  end()
  await clock.advance(1)
  expect(states(at.requests)).toEqual(['pending'])
})

test('requests saved while the session changes conversation stay under their own', async ($, on) => {
  const { at, store } = engine(on)
  await start($)
  await ask($, sent())
  // The session is bound to another conversation, which the mod has not entered yet.
  at.id = 's2'
  await ask($, sent({ target: 'b' }))
  expect(Object.keys(store)).toEqual(['requests:s1'])
  await prompt($, 'something else')
  expect(at.requests).toEqual([])
})

test('a note from Orca is tied to its request, which then waits for the update', async ($, on) => {
  const { at, submitted } = engine(on)
  await start($)
  await ask($, sent())
  await ask($, sent({ target: 'other', links: [] }))
  await prompt($, markdownNote('notes.md'))
  expect(submitted[0]?.text).toBe(markdownNote('notes.md'))
  expect(submitted[0]?.context?.[0]).toContain('request 1: Publish the notes → release v1')
  expect(states(at.requests)).toEqual(['correcting', 'pending'])
  await prompt($, 'thanks')
  expect(submitted[1]).not.toHaveProperty('context')
})

test('a note that did not enter corrects nothing', async ($, on) => {
  const { at } = engine(on)
  await start($)
  await ask($, sent())
  at.refuse = () => ({ drop: 'a Stop stands' })
  await prompt($, markdownNote('notes.md'))
  expect(states(at.requests)).toEqual(['pending'])
})

test('a resumed conversation finds its requests, another starts without any', async ($, on) => {
  const { at } = engine(on, { store: { 'requests:s1': { requests: [request(1), { id: 'bad' }], at: NOW } } })
  await start($)
  expect(at.requests).toEqual([request(1)])
  at.id = 's2'
  await prompt($, 'something else')
  expect(at.requests).toEqual([])
  at.id = 's1'
  await prompt($, 'back')
  expect(at.requests).toEqual([request(1)])
})

test('requests untouched for 30 days are purged at the start', async ($, on) => {
  const { store } = engine(on, { store: { 'requests:old': { requests: [], at: NOW - KEEP_MS - 1 }, 'requests:recent': { requests: [], at: NOW - 1000 }, other: 1 } })
  await start($)
  expect(Object.keys(store).sort()).toEqual(['other', 'requests:recent'])
})
