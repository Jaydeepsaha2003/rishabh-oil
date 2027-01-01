import { useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { errText } from '@/lib/format'
import { loadUser } from '@/lib/session'

/**
 * A GATE SAVE THE SERVER STOPPED because the MNC party has less stock left than
 * the lorry takes. Everyone is told why; an administrator may write a reason
 * and save it anyway (the server checks who they are, and keeps the reason).
 * `ask` runs the save, and runs it again with the reason when one is given.
 */
export function useMncOver(): { ask: <T>(save: (reason?: string) => Promise<T>) => Promise<T>; dialog: React.JSX.Element } {
  const [msg, setMsg] = useState('')
  const [reason, setReason] = useState('')
  const answer = useRef<((reason: string) => void) | null>(null)
  const admin = loadUser()?.role === 'admin'
  const close = (why: string): void => {
    setMsg('')
    answer.current?.(why)
    answer.current = null
  }
  async function ask<T>(save: (reason?: string) => Promise<T>): Promise<T> {
    try {
      return await save()
    } catch (e) {
      const text = errText(e)
      if (!/Only an admin can allow it/.test(text)) throw e
      setReason('')
      setMsg(text)
      const why = await new Promise<string>((done) => {
        answer.current = done
      })
      if (!why) throw new Error('Not saved — it is more than the party has left')
      return save(why)
    }
  }
  const dialog = (
    <Dialog open={!!msg} onOpenChange={(o) => !o && close('')}>
      <DialogContent className="!z-[75] w-[calc(100vw-24px)] max-w-[480px] !rounded-[6px]">
        <DialogTitle className="text-[16px] font-extrabold text-[#B3261E]">Not enough MNC stock</DialogTitle>
        <DialogDescription className="text-[13px] font-semibold leading-relaxed text-[#33473E]">{msg}</DialogDescription>
        {admin && (
          <label className="block">
            <span className="mb-1 block text-[11.5px] font-extrabold text-[#33473E]">Reason for allowing it</span>
            <textarea
              autoFocus
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. BUNGE bill 8632442966 not entered yet"
              className="w-full rounded-[4px] border border-[#C3D2C6] bg-white px-3 py-2 text-[13px] font-semibold text-[#0A1F17] outline-none focus:border-[#0B6B45]"
            />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => close('')} className="h-10 rounded-[4px] border border-[#C3D2C6] px-4 text-[12.5px] font-bold text-[#33473E]">
            {admin ? 'Do not save' : 'Close'}
          </button>
          {admin && (
            <button type="button" disabled={!reason.trim()} onClick={() => close(reason.trim())} className="h-10 rounded-[4px] bg-[#0B3D2E] px-4 text-[12.5px] font-extrabold text-[#C7F03F] disabled:opacity-50">
              Allow and save
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
  return { ask, dialog }
}
