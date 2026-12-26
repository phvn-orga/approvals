// What the approvals mod publishes, and its noun `$.approvals`. `requests` is
// read by other mods and by whoever shows the list elsewhere: keep the key and
// its shape stable. The other keys are the mod's own.

/** Why the person has to answer: a choice they have not made, a text others read in their name, private information made public, what cannot be undone, an outcome to see first. */
export type ApprovalReason = 'decision' | 'voice' | 'exposure' | 'loss' | 'result'

/** What to read before answering: a file by its absolute path, or a page. */
export type ApprovalLink = { kind: 'file'; path: string } | { kind: 'url'; url: string }

/** `pending`: waits for the person; `correcting`: they asked for a change, it waits for the agent's update; the others are closed. */
export type ApprovalState = 'pending' | 'correcting' | 'approved' | 'refused' | 'withdrawn'

export type ApprovalRequest = {
  /** Its number in the conversation, from 1. */
  id: number
  action: string
  /** What the action acts on, exactly. */
  target: string
  reason: ApprovalReason
  /** What happens if the person refuses. */
  ifRefused: string
  links: ApprovalLink[]
  state: ApprovalState
  /** When it was first asked (ms). */
  askedAt: number
  /** When it last changed, by an update or an answer (ms). */
  updatedAt: number
}

export type ApprovalAnswer = 'approve' | 'correct' | 'refuse'

/** The band row's own state: whether the list is folded to one line, and the request a correction is being typed for. */
export type ApprovalsView = {
  isFolded: boolean
  correcting: number | null
}

/** `$.approvals`, for whoever shows the requests elsewhere. */
export type Approvals = {
  /**
   * Answers a request for the person, as the band's buttons do: a prompt of
   * theirs naming it, which starts a turn once the session is idle. False, and
   * nothing sent, when the request does not take this answer: it is closed, a
   * correction has no text, or it waits for the agent's update and cannot be
   * approved. The answer does not wait for the prompt to enter: when that is
   * refused, the request goes back to the state it had.
   *
   * `updatedAt`: the request's, as the person read it. Given, an answer to a
   * request changed since is not taken.
   *
   * @example
   * await $.approvals.answer({ id: request.id, answer: 'approve', updatedAt: request.updatedAt })
   */
  answer: (request: { id: number; answer: ApprovalAnswer; text?: string; updatedAt?: number }) => Promise<boolean>
}

declare module 'claude-code' {
  interface EngineInterface {
    approvals: Approvals
  }
  interface PluginState {
    approvals: {
      requests: ApprovalRequest[]
      view: Shaped<ApprovalsView>
      /** The session id the requests belong to; null before the first start. */
      conversation: string | null
    }
  }
}
