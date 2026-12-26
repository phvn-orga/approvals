// The band row: every open request in a frame, with why the person is asked,
// what to read and its answers; or, folded, one line that counts them. The mod
// draws none of what there is to read: a link opens it where files and pages
// are read. When the row is taller than the band's room, the engine scrolls it.

import { CORRECTING, REASONS, hrefOf, linkLabel } from './rules'
import type { ApprovalAnswer, ApprovalRequest, ApprovalsView } from '../types'

type Elements = { Box: any; Text: any; Button: any; Input: any; Link: any }

const INK = '#e6e6e6'
const DIM = '#7f848e'
const FRAME = '#8b929e'
const YELLOW = '#e5c07b'

/** The key of the correction's input: one at a time, under its request. */
export const CORRECTION_INPUT = 'approval-correction-input'

export type ListActs = {
  fold: () => Promise<void>
  answer: (r: ApprovalRequest, answer: ApprovalAnswer) => Promise<void>
  correct: (r: ApprovalRequest) => Promise<void>
  send: (r: ApprovalRequest, text: string) => Promise<void>
}

const countText = (open: readonly ApprovalRequest[]) => {
  const correcting = open.filter(r => r.state === 'correcting').length
  const waiting = open.length - correcting
  return [waiting > 0 && `${waiting} waiting for you`, correcting > 0 && `${correcting} being corrected`].filter(Boolean).join(' · ')
}

/** The folded row: how many wait, and the first of them; a click opens the list. */
export const drawFolded = ({ Box, Text, Button }: Elements, open: readonly ApprovalRequest[], cols: number, unfold: () => Promise<void>) => {
  const first = open.find(r => r.state === 'pending') ?? open[0]
  return (
    <Box flexDirection="row" width={cols}>
      <Box flexShrink={0} width={2}>
        <Text color={YELLOW}>◇</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        <Button key="approvals-open" plain onPress={unfold}>
          <Text wrap="wrap">
            <Text bold color={INK}>
              Approvals
            </Text>
            <Text color={DIM}>{` · ${countText(open)}${first ? ` · ${first.action}` : ''}`}</Text>
          </Text>
        </Button>
      </Box>
    </Box>
  )
}

const drawRequest = ({ Box, Text, Button, Input, Link }: Elements, r: ApprovalRequest, isTyping: boolean, isFirst: boolean, canOpenFiles: boolean, act: ListActs) => {
  const isCorrecting = r.state === 'correcting'
  return (
    <Box key={`approval-${r.id}`} flexDirection="row" marginTop={isFirst ? 0 : 1}>
      <Box flexShrink={0} width={5}>
        <Text color={isCorrecting ? DIM : YELLOW}>{`◇ ${r.id}`}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} flexDirection="column">
        <Text wrap="wrap">
          <Text bold color={INK}>
            {r.action}
          </Text>
          <Text color={INK}>{` → ${r.target}`}</Text>
        </Text>
        <Text wrap="wrap" color={DIM}>
          <Text color={YELLOW}>{REASONS[r.reason]}</Text>
          {` · if refused: ${r.ifRefused}`}
        </Text>
        {r.links.length > 0 && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
            {r.links.map(link => (
              <Text key={hrefOf(link)}>
                {link.kind === 'url' || canOpenFiles ? <Link href={hrefOf(link)}>{linkLabel(link)}</Link> : linkLabel(link)}
              </Text>
            ))}
          </Box>
        )}
        {isCorrecting && <Text color={DIM}>{CORRECTING}</Text>}
        {isTyping ? (
          <Input key={CORRECTION_INPUT} autoFocus placeholder="What to change (Esc or empty to cancel)" submitLabel="send" onSubmit={(text: string) => act.send(r, text)} />
        ) : (
          <Box flexDirection="row" columnGap={2}>
            {!isCorrecting && <Button key={`approval-approve-${r.id}`} label="Approve" onPress={() => act.answer(r, 'approve')} />}
            <Button key={`approval-correct-${r.id}`} label="Correct" onPress={() => act.correct(r)} />
            <Button key={`approval-refuse-${r.id}`} label="Refuse" onPress={() => act.answer(r, 'refuse')} />
          </Box>
        )}
      </Box>
    </Box>
  )
}

/** Every open request, the oldest first, so that a number keeps its place. Only the terminal opens a file: the other surfaces take https links alone. */
export const drawList = (els: Elements, open: readonly ApprovalRequest[], view: ApprovalsView, cols: number, canOpenFiles: boolean, act: ListActs) => {
  const { Box, Text, Button } = els
  return (
    <Box flexDirection="column" width={cols} borderStyle="round" borderColor={FRAME} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={YELLOW}>● </Text>
          <Text bold color={INK}>
            Approvals
          </Text>
          <Text color={DIM}>{` · ${countText(open)}`}</Text>
        </Text>
        <Button key="approvals-fold" plain onPress={act.fold}>
          <Text color={DIM}>–</Text>
        </Button>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {open.map((r, i) => drawRequest(els, r, view.correcting === r.id, i === 0, canOpenFiles, act))}
      </Box>
    </Box>
  )
}
