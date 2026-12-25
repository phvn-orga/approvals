// The approvals mod: the main thread asks for the person's approval of an
// action with a tool of the mod (rules.ts), which returns at once. The requests
// are published in the mod's state for whoever reads them, saved per
// conversation for a resume, and drawn as a band row (row.tsx) the person
// answers from; `/approvals` answers too, where the row is not drawn, and
// another mod does through `$.approvals`. An answer goes out as a prompt naming
// its request, and a note sent from Orca on a linked file or page is tied to
// its request. The mod neither allows nor stops an action: auto mode keeps
// judging each one.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { KEEP_MS, TOOL, answerIn, answerPrompt, answered, applyCall, callFrom, isOpen, listText, nameOf, noteContext, requestFromSaved, requestsNoted, savedText, typedFrom } from './rules'
import { CORRECTION_INPUT, drawFolded, drawList } from './row'
import type { ApprovalAnswer, ApprovalRequest, Approvals, ApprovalsView } from '../types'

type $ = EngineInterface

// Plain, with no shape tag: other mods read it as it is.
const requestsState = atom({ plugin: 'approvals', key: 'requests' } as const, [] as ApprovalRequest[])
// Change a tag when its value's fields change: a value an earlier version stored outlives a reload.
const VIEW: ApprovalsView = { isFolded: false, correcting: null }
const viewState = atom({ plugin: 'approvals', key: 'view' } as const, VIEW, { shape: 'view-1' })
const conversationState = atom({ plugin: 'approvals', key: 'conversation' } as const, null as string | null)

// The tool's full name, as TOOL.name gives it under this plugin: a matcher takes a literal.
const TOOL_FULL_NAME = 'mcp__approvals__request_approval'

/** The noun as `engine.create` adds it: this mod's hook answers its call, so a call gets this only when it fails. */
const STUB: Approvals = { answer: async () => false }

/** Whose prompts are the person's own: one of another session or of a task never answers a request. */
const PERSON = ['composer', 'bridge', 'sdk']

// ---- Store: each conversation's requests, under its session id, so a resume finds them ----

const PREFIX = 'requests:'

// The answers whose prompt has not entered yet, by request: the request as it
// was before. Saved so, a session that ends first finds it waiting again.
const sending = new Map<number, ApprovalRequest>()

// Saves one after another, each of what the state holds when it runs: two at
// once never leave the store with the earlier one's requests.
let saving: Promise<void> = Promise.resolve()

// A failed write costs the requests a resume, never the call under way.
async function save($: $) {
  const run = saving.then(async () => {
    try {
      const requests = (await read($, requestsState)).map(r => sending.get(r.id) ?? r)
      await $.store.set(`${PREFIX}${await $.session.id()}`, { requests, at: await $.clock.now() })
    } catch {}
  })
  saving = run
  await run
}

async function load($: $, id: string): Promise<ApprovalRequest[]> {
  const saved = (await $.store.get(`${PREFIX}${id}`)) as { requests?: unknown } | undefined
  return Array.isArray(saved?.requests) ? saved.requests.map(requestFromSaved).filter(r => r !== null) : []
}

async function purge($: $) {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue
    const saved = (await $.store.get(key)) as { at?: unknown } | undefined
    if (typeof saved?.at !== 'number' || now - saved.at > KEEP_MS) await $.store.delete(key)
  }
}

// ---- Conversations ----

// The conversation the session is in, entered when it is not the one the
// state holds: with the requests saved under its id, none for a new one. A
// branch or a rewind that carried rows goes on with the requests it had.
async function enter($: $, isContinued = false) {
  const id = await $.session.id()
  if ((await read($, conversationState)) === id) return
  if (!isContinued) {
    const saved = await load($, id).catch(() => [])
    sending.clear()
    await update($, requestsState, () => saved)
    await update($, viewState, () => VIEW)
  }
  await update($, conversationState, () => id)
  if (isContinued) await save($)
}

// ---- The tool ----

// A file that is not there would open on nothing: the agent is told before the person sees it.
async function missingFile($: $, links: ApprovalRequest['links']): Promise<string | null> {
  for (const link of links) {
    if (link.kind === 'file' && !(await $.fs.exists(link.path).catch(() => false))) return link.path
  }
  return null
}

async function onTool($: $, input: unknown, agentId: string | undefined) {
  if (agentId !== undefined) return { deny: `${TOOL.name} is the main thread's: say in your report what needs an approval, and why.` }
  const call = callFrom(input, await $.session.cwd())
  if ('error' in call) return { deny: call.error }
  const missing = call.kind === 'ask' ? await missingFile($, call.fields.links ?? []) : null
  if (missing !== null) return { deny: `This file cannot be read: ${missing}. Nothing was saved.` }
  const now = await $.clock.now()
  let outcome: ReturnType<typeof applyCall> | undefined
  await update($, requestsState, requests => {
    // Run again on a version miss: only the last run's outcome answers.
    outcome = applyCall(requests, call, now)
    return 'error' in outcome ? requests : outcome.requests
  })
  if (outcome === undefined || 'error' in outcome) return { deny: outcome?.error ?? 'Nothing was saved.' }
  await save($)
  return { result: savedText(outcome.requests, outcome.id) }
}

// ---- Answering ----

type Taken = { before: ApprovalRequest; after: ApprovalRequest; conversation: string | null; answer: ApprovalAnswer; text: string }

type Given = { id: number; answer: ApprovalAnswer; text?: string; updatedAt?: number }

// The answer put on its request, its prompt still to send; null when the request does not take it.
async function take($: $, { id, answer, text = '', updatedAt }: Given): Promise<Taken | null> {
  if (answer === 'correct' && !text.trim()) return null
  const now = await $.clock.now()
  let pair: { before: ApprovalRequest; after: ApprovalRequest } | null = null
  await update($, requestsState, requests => {
    const before = requests.find(r => r.id === id)
    const after = before ? answered(before, answer, now, updatedAt) : null
    pair = before && after ? { before, after } : null
    return after ? requests.map(r => (r === before ? after : r)) : requests
  })
  const p = pair as { before: ApprovalRequest; after: ApprovalRequest } | null
  if (!p) return null
  sending.set(id, p.before)
  return { ...p, conversation: await read($, conversationState), answer, text }
}

// The prompt waits for the running turn to end: sent into it, it would not
// count as the person's. `consent`: the act of theirs on this mod that it answers.
async function send($: $, taken: Taken, consent?: string): Promise<void> {
  const prompt = answerPrompt(taken.before, taken.answer, taken.text)
  const refusal = await $.prompt.submit({ text: prompt, asUser: true, ...(consent ? { consent } : {}) }).then(
    r => r.drop,
    error => String(error),
  )
  await settle($, taken, prompt, refusal)
}

// The engine refuses a prompt sent under a hook that the running turn waits on: it goes from a timer.
function sendLater($: $, taken: Taken) {
  $.clock.after(0, () => void send($, taken))
}

// Under a command's hook the engine takes a prompt only for the person's own
// typing at this machine, and refuses it from a phone or another mod: it then
// goes later, without their consent attached.
async function sendFromCommand($: $, taken: Taken) {
  const prompt = answerPrompt(taken.before, taken.answer, taken.text)
  try {
    const r = await $.prompt.submit({ text: prompt, asUser: true, consent: 'Answered with /approvals' })
    await settle($, taken, prompt, r.drop)
  } catch {
    sendLater($, taken)
  }
}

// The prompt entered, or was refused (another mod, a settings hook, a Stop):
// the request then waits again, unless something changed it since.
async function settle($: $, { before, after, conversation, text }: Taken, prompt: string, refusal: string | undefined) {
  if ((await read($, conversationState)) !== conversation) return
  if (sending.get(before.id) === before) sending.delete(before.id)
  if (refusal !== undefined) {
    await update($, requestsState, requests => requests.map(r => (r.id === after.id && r.state === after.state && r.updatedAt === after.updatedAt ? before : r)))
  }
  await save($)
  // What refused it may have given the text back, in the prompt box or in its reason: the person has it then.
  if (refusal === undefined || refusal.includes(prompt) || (await $.prompt.read()).text.includes(prompt)) return
  $.ui.log(`approvals: the answer to ${nameOf(before)} was not sent (${refusal})${text ? `: ${text}` : ''}`)
}

// From another mod, whose hook the running turn may wait on.
async function answerFor($: $, given: Given): Promise<boolean> {
  const taken = await take($, given)
  if (!taken) return false
  sendLater($, taken)
  return true
}

const DONE: Record<ApprovalAnswer, string> = { approve: 'Approved', correct: 'Correction sent for', refuse: 'Refused' }

async function onCommand($: $, args: string): Promise<string> {
  await enter($)
  const typed = typedFrom(args)
  if (typed === null) return listText(await read($, requestsState))
  if ('error' in typed) return typed.error
  const taken = await take($, typed)
  if (!taken) {
    const isWaiting = (await read($, requestsState)).some(r => r.id === typed.id && isOpen(r))
    return isWaiting ? `Request ${typed.id} waits for the correction to be made: it cannot be approved yet.` : `No request ${typed.id} is waiting.`
  }
  // Not awaited: the prompt enters once the command has answered.
  void sendFromCommand($, taken)
  return `${DONE[typed.answer]} ${nameOf(taken.before)}`
}

// ---- What the person sends ----

// The prompt that entered may carry an answer the mod could not send, or notes on what a request links to.
async function afterPrompt($: $, text: string, noted: readonly ApprovalRequest[]) {
  const now = await $.clock.now()
  let isChanged = false
  await update($, requestsState, requests => {
    const next = requests.map(r => {
      const answer = isOpen(r) ? answerIn(r, text) : null
      const isNoted = noted.some(n => n.id === r.id && n.updatedAt === r.updatedAt)
      return (answer ?? (isNoted ? 'correct' : null)) === null ? r : (answered(r, answer ?? 'correct', now) ?? r)
    })
    isChanged = next.some((r, i) => r !== requests[i])
    return isChanged ? next : requests
  })
  if (isChanged) await save($)
}

// ---- The band row's acts ----

async function fold($: $) {
  await update($, viewState, v => ({ isFolded: !v.isFolded, correcting: null }))
}

async function closeCorrection($: $) {
  await update($, viewState, v => (v.correcting === null ? v : { ...v, correcting: null }))
}

// The input takes the band's keys: the ring may stand on the button the person
// pressed, where autoFocus alone leaves it.
async function openCorrection($: $, id: number, requestId: string) {
  await update($, viewState, v => ({ ...v, correcting: id }))
  await $.ui.focus({ requestId, key: CORRECTION_INPUT }).catch(() => undefined)
}

async function press($: $, given: Given) {
  await closeCorrection($)
  const taken = await take($, given)
  if (taken) await send($, taken, 'Answered a request for approval')
}

export const register: Register = on => {
  on('engine.create', async (_, e, next) => ({ ...(await next(e)), approvals: STUB }))
  on('approvals.answer', async ($, e) => ({ value: await answerFor($, e) }))

  on('session.start', async ($, e, next) => {
    // A conversation that does not read costs its requests, never the command and the tool.
    await enter($).catch(() => undefined)
    void purge($).catch(() => undefined)
    await $.command.register({
      name: 'approvals',
      description: 'Lists the requests for your approval, or answers one',
      argumentHint: '[approve|refuse|correct <number>]',
      // The person answers while the agent works.
      immediate: true,
    })
    await $.tool.register({ ...TOOL, isDeferred: false })
    return next(e)
  })

  on('session.load', async ($, e, next) => {
    const r = await next(e)
    if (r.id !== undefined) await enter($, (e.messages?.length ?? 0) > 0).catch(() => undefined)
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    await enter($).catch(() => undefined)
    if (e.command !== undefined || !PERSON.includes(e.origin.kind)) return next(e)
    const noted = requestsNoted(await read($, requestsState), e.text, await $.session.cwd())
    const r = await next(noted.length > 0 ? { ...e, context: [...(e.context ?? []), noteContext(noted)] } : e)
    if (r.drop === undefined) await afterPrompt($, e.text, noted).catch(() => undefined)
    return r
  })

  on('tool.run', { tool: TOOL_FULL_NAME }, async ($, e) => onTool($, e, (e as { agentId?: string }).agentId)).catch(() => ({
    deny: `The approvals mod failed while saving the request; call ${TOOL.name} again.`,
  }))

  on('command.run', { command: 'approvals' }, async ($, e) => ({ text: await onCommand($, e.args), isTextDisplayOnly: true as const }))

  // Esc in the correction's input cancels it; the key goes on and hands the keys back to the prompt.
  on('ui.key', { component: 'AbovePrompt', key: 'escape' }, async ($, e, next) => {
    await closeCorrection($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'approvals' || e.props.hasSurvey) return next(e)
    const open = (await read($, requestsState)).filter(isOpen)
    if (open.length === 0) return next(e)
    const els = $.ui.resolve(e)
    const view = await read($, viewState)
    if (view.isFolded) return drawFolded(els, open, e.props.bodyColumns, () => fold($))
    return drawList(els, open, view, e.props.bodyColumns, e.surface === 'terminal', {
      fold: () => fold($),
      answer: (r, answer) => press($, { id: r.id, answer, updatedAt: r.updatedAt }),
      correct: r => openCorrection($, r.id, e.requestId),
      send: (r, text) => press($, { id: r.id, answer: 'correct', text, updatedAt: r.updatedAt }),
    })
  })
}
