// The rules of the requests, pure so the tests pin each one: the tool the main
// thread asks with, what a call or an answer changes, which requests a note
// from Orca is about, and the texts the agent and the person read.

import type { ApprovalAnswer, ApprovalLink, ApprovalReason, ApprovalRequest, ApprovalState } from '../types'

/** Each reason, in the words the person reads. */
export const REASONS: Record<ApprovalReason, string> = {
  decision: 'your decision',
  voice: 'in your name',
  exposure: 'makes information public',
  loss: 'cannot be undone',
  result: 'to see first',
}
const REASON_NAMES = Object.keys(REASONS) as ApprovalReason[]
const STATES: readonly ApprovalState[] = ['pending', 'correcting', 'approved', 'refused', 'withdrawn']
export const ANSWERS: readonly ApprovalAnswer[] = ['approve', 'correct', 'refuse']

export const isOpen = (r: { state: ApprovalState }) => r.state === 'pending' || r.state === 'correcting'

/** How many requests the conversation keeps, closed ones included: past it the oldest closed go first. */
export const REQUESTS_KEEP = 40
/** How long a conversation's requests are kept for a resume after their last change. */
export const KEEP_MS = 30 * 24 * 3600 * 1000

export const TOOL = {
  name: 'request_approval',
  description: [
    "Ask for the person's approval of one action. The request joins a list they answer when they come back, and the call returns at once: go on with what does not depend on it. The answer arrives later as a prompt that names the request.",
    'Ask when the action has one of these reasons. decision: it settles a choice the person has not made. voice: someone else will read a text in their name. exposure: private or professional information becomes public. loss: it cannot be undone, or touches something you did not create. result: they have to see the outcome first. What counts is what the action commits to, not where it happens.',
    'With none of these reasons, act and say so. Do not ask again for an action already asked for, unless its content brings something the person does not know. "Just in case" is not a reason. Ask too when auto mode refused an action that is still needed.',
    'One action per request, each answered on its own. Put what there is to read in links, never in the request: a text to publish is a Markdown file, and the file they read is the one you send, unchanged.',
    'Do not repeat the requests in your answers, nor ask for the same approval there.',
    'An approval covers that action on that target, once. After a correction, make the change, then call again with the id: the request cannot be approved until you do. Send the id with withdraw: true when the action is no longer needed, or when the person answered it in the conversation.',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'integer', description: 'The number of a request to update or withdraw; left out for a new one. An update keeps the fields it leaves out.' },
      action: { type: 'string', description: 'What you will do, in a few words, starting with a verb.' },
      target: { type: 'string', description: 'Exactly what it acts on, and nothing else: the repository and pull request, the channel, the file, the recipient.' },
      reason: { type: 'string', enum: REASON_NAMES },
      ifRefused: { type: 'string', description: 'What happens if they refuse, in one sentence.' },
      links: { type: 'array', items: { type: 'string' }, description: 'What to read before answering: file paths and http(s) URLs. Empty when there is nothing to read.' },
      withdraw: { type: 'boolean', description: 'Takes the request off the list; only the id is read.' },
    },
  },
}

// ---- Links ----

const isWindowsPath = (path: string) => /^[A-Za-z]:[\\/]/.test(path)

/** A path made absolute from `cwd`, its `.` and `..` taken out, with the separators of its system. */
export const absolutePath = (path: string, cwd: string): string => {
  const isWindows = isWindowsPath(path) || (!path.startsWith('/') && isWindowsPath(cwd))
  const whole = isWindowsPath(path) || path.startsWith('/') ? path : `${cwd}/${path}`
  const parts: string[] = []
  for (const part of whole.split(isWindows ? /[\\/]/ : '/')) {
    if (part === '..') parts.splice(isWindows ? Math.max(1, parts.length - 1) : Math.max(0, parts.length - 1))
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return isWindows ? parts.join('\\') + (parts.length === 1 ? '\\' : '') : `/${parts.join('/')}`
}

const linkFrom = (v: string, cwd: string): ApprovalLink | null => {
  const text = v.trim()
  if (/\p{Cc}/u.test(text)) return null
  if (/^https?:\/\/\S+$/i.test(text)) return { kind: 'url', url: text }
  if (!text || /^[A-Za-z][\w+.-]+:/.test(text)) return null
  return { kind: 'file', path: absolutePath(text, cwd) }
}

/** Where a click on a link goes. */
export const hrefOf = (link: ApprovalLink): string => {
  if (link.kind === 'url') return link.url
  const path = isWindowsPath(link.path) ? `/${link.path.replaceAll('\\', '/')}` : link.path
  return `file://${path.split('/').map(encodeURIComponent).join('/').replace(/^\/([A-Za-z])%3A/, '/$1:')}`
}

const LABEL_MAX = 60

/** A link as the row names it: a file by its folder and name, a page without its scheme. */
export const linkLabel = (link: ApprovalLink): string => {
  const text = link.kind === 'url' ? link.url.replace(/^https?:\/\//i, '').replace(/\/$/, '') : link.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text
}

const linkText = (link: ApprovalLink) => (link.kind === 'url' ? link.url : link.path)

// ---- The tool's calls ----

type Fields = Pick<ApprovalRequest, 'action' | 'target' | 'reason' | 'ifRefused' | 'links'>

/** A call of the tool that reads: a request to withdraw, one to update, or a new one (`id` null, every field there). */
export type Call = { kind: 'withdraw'; id: number } | { kind: 'ask'; id: number | null; fields: Partial<Fields> }

// Without control characters: the engine refuses the whole row for one.
const oneLine = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')

/** The call as the tool takes it, or why it does not read, so that the agent sends it again. */
export const callFrom = (input: unknown, cwd: string): Call | { error: string } => {
  const v = (input ?? {}) as Record<string, unknown>
  const id = v.id ?? null
  if (id !== null && (typeof id !== 'number' || !Number.isInteger(id))) return { error: 'id must be the number of a request. Nothing was saved.' }
  if (v.withdraw === true) return id === null ? { error: 'withdraw needs the id of the request. Nothing was saved.' } : { kind: 'withdraw', id }
  const fields: Partial<Fields> = {}
  const wrong: string[] = []
  for (const key of ['action', 'target', 'ifRefused'] as const) {
    if (v[key] === undefined && id !== null) continue
    const text = oneLine(v[key])
    if (text) fields[key] = text
    else wrong.push(key)
  }
  if (v.reason !== undefined || id === null) {
    const reason = REASON_NAMES.find(x => x === v.reason)
    if (reason) fields.reason = reason
    else wrong.push(`reason (one of ${REASON_NAMES.join(', ')})`)
  }
  if (v.links !== undefined || id === null) {
    const links = (Array.isArray(v.links) ? v.links : v.links === undefined ? [] : [null]).map(x => (typeof x === 'string' ? linkFrom(x, cwd) : null))
    if (links.every(x => x !== null)) fields.links = links
    else wrong.push('links (a list of file paths and http(s) URLs)')
  }
  return wrong.length > 0 ? { error: `Missing or invalid ${wrong.join(', ')}. Nothing was saved.` } : { kind: 'ask', id, fields }
}

/** What a closed request answers to a call or an answer that comes too late. */
const closedText = (r: ApprovalRequest) =>
  r.state === 'withdrawn' ? `Request ${r.id} was withdrawn.` : `Request ${r.id} is already ${r.state}: the answer reaches you as a prompt.`

/** The requests after a call of the tool, and the one it was about; or why it changes nothing. `isCorrectionUnsent`: the agent has not read the correction yet, so its update does not answer it. */
export const applyCall = (prev: readonly ApprovalRequest[], call: Call, now: number, isCorrectionUnsent = false): { requests: ApprovalRequest[]; id: number } | { error: string } => {
  if (call.kind === 'ask' && call.id === null) {
    const id = Math.max(0, ...prev.map(r => r.id)) + 1
    const requests: ApprovalRequest[] = [...prev, { ...(call.fields as Fields), id, state: 'pending', askedAt: now, updatedAt: now }]
    while (requests.length > REQUESTS_KEEP) {
      const oldestClosed = requests.findIndex(r => !isOpen(r))
      if (oldestClosed < 0) break
      requests.splice(oldestClosed, 1)
    }
    return { requests, id }
  }
  const before = prev.find(r => r.id === call.id)
  if (!before) return { error: `No request has the id ${call.id}. Nothing was saved.` }
  if (!isOpen(before)) return { error: `${closedText(before)} Nothing was saved; for another action, make a new request.` }
  const after: ApprovalRequest = call.kind === 'withdraw' ? { ...before, state: 'withdrawn', updatedAt: now } : { ...before, ...call.fields, state: isCorrectionUnsent ? before.state : 'pending', updatedAt: now }
  return { requests: prev.map(r => (r === before ? after : r)), id: before.id }
}

/** What the tool answers: the request's number, and those that still wait. */
export const savedText = (requests: readonly ApprovalRequest[], id: number): string => {
  const isWithdrawn = requests.find(r => r.id === id)?.state === 'withdrawn'
  const open = requests.filter(isOpen).map(r => `${r.id} "${r.action}" (${r.state})`)
  return [
    isWithdrawn ? `Request ${id} is withdrawn.` : `Request ${id} is in the list. Go on with what does not depend on it: the answer arrives as a prompt.`,
    open.length > 0 ? `Open requests: ${open.join(', ')}.` : 'No request is open.',
  ].join(' ')
}

// ---- Answers ----

const ANSWERED: Record<ApprovalAnswer, ApprovalState> = { approve: 'approved', correct: 'correcting', refuse: 'refused' }

/** The request after an answer; null when it does not take it: closed, changed since `updatedAt`, or approved before the update a correction asked for. */
export const answered = (r: ApprovalRequest, answer: ApprovalAnswer, now: number, updatedAt = r.updatedAt): ApprovalRequest | null =>
  !isOpen(r) || r.updatedAt !== updatedAt || (answer === 'approve' && r.state === 'correcting') ? null : { ...r, state: ANSWERED[answer], updatedAt: now }

const VERBS: Record<ApprovalAnswer, string> = { approve: 'I approve', correct: 'I want a change to', refuse: 'I refuse' }

export const nameOf = (r: ApprovalRequest) => `request ${r.id}: ${r.action} → ${r.target}`

const answerHead = (r: ApprovalRequest, answer: ApprovalAnswer) => `${VERBS[answer]} ${nameOf(r)}`

/** The prompt an answer goes out as. It says all of the request: the conversation may have been compacted since. */
export const answerPrompt = (r: ApprovalRequest, answer: ApprovalAnswer, text = ''): string => {
  const head = answerHead(r, answer)
  if (answer === 'approve') return [head, 'Go ahead.', ...(r.links.length > 0 ? [`What I read: ${r.links.map(linkText).join(' , ')}`] : [])].join('\n')
  if (answer === 'refuse') return `${head}\nDo not do it. What you said would happen then: ${r.ifRefused}`
  return `${head}\n\n${text.trim()}\n\nMake the change, then update the request with ${TOOL.name} and its id.`
}

/** The answer to this request a prompt of the person's carries, one the mod could not send and they sent themselves; null without any. */
export const answerIn = (r: ApprovalRequest, prompt: string): ApprovalAnswer | null => {
  const lines = prompt.split('\n')
  return ANSWERS.find(a => lines.includes(answerHead(r, a))) ?? null
}

// ---- Notes from Orca ----

/** What the notes in a prompt are on: files by the path Orca gives, relative to the workspace or absolute, and pages by their address without query and fragment. */
export const notedIn = (prompt: string): string[] => {
  const lines = prompt.split(/\r?\n/)
  const files = lines.flatMap((line, i) => {
    const path = /^File: (.+)$/.exec(line)?.[1]
    return path && /^(Source: markdown|Lines?: \d|Scope: file)/.test(lines[i + 1] ?? '') ? [path.trim()] : []
  })
  const pages = /^## Design Feedback/m.test(prompt) ? lines.flatMap(line => /^\*\*URL:\*\* `*\s?(.+?)\s?`*$/.exec(line)?.[1] ?? []) : []
  return [...new Set([...files, ...pages])]
}

const pageOf = (url: string) => {
  try {
    const { protocol, host, pathname } = new URL(url)
    return `${protocol}//${host}${pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

const pathOf = (noted: string) => {
  if (!/^file:\/\//i.test(noted)) return noted
  try {
    const path = decodeURIComponent(new URL(noted).pathname)
    return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path
  } catch {
    return noted
  }
}

// Compared with one separator, and without case where the system ignores it.
const comparable = (path: string) => (isWindowsPath(path) ? path.replaceAll('\\', '/').toLowerCase() : path)

/** The path of the file a note's is a copy of, its first `/` and a drive's colon left out; null when it is on no copy. */
const copiedIn = (note: string) => /(?:^|[\\/])\.drafts[\\/]copy-of[\\/](.+)$/.exec(note)?.[1] ?? null

/** Whether `copied`, as `copiedIn` gives it, is the file at `path`. */
const isCopyOf = (copied: string, path: string) =>
  isWindowsPath(path) ? comparable(path).replace(':', '') === copied.replaceAll('\\', '/').toLowerCase() : path === `/${copied.replaceAll('\\', '/')}`

const isOnFile = (noted: string, path: string, isWithin: boolean, cwd: string) => {
  const note = pathOf(noted)
  if (comparable(absolutePath(note, cwd)) === comparable(path)) return true
  const copied = copiedIn(note)
  if (copied !== null && isCopyOf(copied, path)) return true
  if (!isWithin || note.startsWith('/') || isWindowsPath(note)) return false
  const tail = `/${note.replaceAll('\\', '/').replace(/^\.\//, '')}`
  return isWindowsPath(path) ? comparable(path).endsWith(tail.toLowerCase()) : path.endsWith(tail)
}

/** The open requests that link to what the notes of a prompt are on. A relative path is one from the session's folder, else the end of a linked one: Orca's workspace may start above or below that folder. */
export const requestsNoted = (requests: readonly ApprovalRequest[], prompt: string, cwd: string): ApprovalRequest[] => {
  const open = requests.filter(isOpen)
  const found = notedIn(prompt).flatMap(noted => {
    const page = /^https?:/i.test(noted) ? pageOf(noted) : null
    if (page !== null) return open.filter(r => r.links.some(l => l.kind === 'url' && pageOf(l.url) === page))
    const on = (isWithin: boolean) => open.filter(r => r.links.some(l => l.kind === 'file' && isOnFile(noted, l.path, isWithin, cwd)))
    const exact = on(false)
    return exact.length > 0 ? exact : on(true)
  })
  return open.filter(r => found.includes(r))
}

/** The linked files that the notes of a prompt are on a copy of. */
const originalsNoted = (requests: readonly ApprovalRequest[], prompt: string): string[] => {
  const copies = notedIn(prompt).flatMap(noted => copiedIn(pathOf(noted)) ?? [])
  return [...new Set(requests.flatMap(r => r.links.flatMap(l => (l.kind === 'file' && copies.some(c => isCopyOf(c, l.path)) ? [l.path] : []))))]
}

/** What the agent reads beside a prompt whose notes are on what these requests link to. */
export const noteContext = (requests: readonly ApprovalRequest[], prompt: string): string => {
  const originals = originalsNoted(requests, prompt)
  return [
    `The person left these notes on what you gave them to read for ${requests.map(nameOf).join(' ; ')}.`,
    requests.length > 1 ? 'Several requests link to it: when the notes do not say which one they are about, ask.' : '',
    originals.length > 0 ? `A path under .drafts/copy-of/ is a copy made for reading: change the original, not the copy: ${originals.join(' , ')}.` : '',
    `They ask for a correction: make the change, then update the request with ${TOOL.name} and its id. It cannot be approved until you do.`,
  ]
    .filter(Boolean)
    .join(' ')
}

// ---- The command ----

export const COMMAND_HELP = 'Answer with /approvals approve <number>, /approvals refuse <number> or /approvals correct <number> <what to change>.'

export type Typed = { id: number; answer: ApprovalAnswer; text: string }

/** What follows `/approvals`: null for the list, an answer, or why it does not read. */
export const typedFrom = (args: string): Typed | null | { error: string } => {
  if (!args.trim()) return null
  const [, word = '', number = '', text = ''] = /^\s*(\S+)\s*#?(\d*)\s*([\s\S]*)$/.exec(args) ?? []
  const answer = ANSWERS.find(a => a === word.toLowerCase())
  if (!answer || !number) return { error: COMMAND_HELP }
  if (answer !== 'correct' && text.trim()) return { error: `Nothing was sent: /approvals ${answer} takes the number alone. To ask for a change: /approvals correct ${number} <what to change>.` }
  if (answer === 'correct' && !text.trim()) return { error: `Say what to change: /approvals correct ${number} <what to change>.` }
  return { id: Number(number), answer, text: text.trim() }
}

/** The open requests as text, for `/approvals`. */
export const listText = (requests: readonly ApprovalRequest[]): string => {
  const open = requests.filter(isOpen)
  if (open.length === 0) return 'No request is waiting for your approval.'
  const texts = open.map(r =>
    [`${r.id}. ${r.action} → ${r.target}`, `   ${reasonLine(r)}`, ...(r.state === 'correcting' ? [`   ${CORRECTING}`] : []), ...r.links.map(l => `   ${linkText(l)}`)].join('\n'),
  )
  return [...texts, COMMAND_HELP].join('\n\n')
}

export const reasonLine = (r: ApprovalRequest) => `${REASONS[r.reason]} · if refused: ${r.ifRefused}`

export const CORRECTING = 'correction sent, waiting for the update'

// ---- Saved requests ----

/** A request as it was saved, or null when it does not read as one. */
export const requestFromSaved = (v: unknown): ApprovalRequest | null => {
  const r = (v ?? {}) as ApprovalRequest
  const isText = [r.action, r.target, r.ifRefused].every(x => typeof x === 'string')
  const isTimed = [r.id, r.askedAt, r.updatedAt].every(x => typeof x === 'number')
  const isLinks = Array.isArray(r.links) && r.links.every(l => (l?.kind === 'file' ? typeof l.path === 'string' : l?.kind === 'url' && typeof l.url === 'string'))
  return isText && isTimed && isLinks && REASON_NAMES.includes(r.reason) && STATES.includes(r.state) ? r : null
}
