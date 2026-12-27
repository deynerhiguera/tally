import { useEffect, useRef, useState } from 'react'

/** How far (px) the finger must pull down from the top before releasing refreshes. */
export const PULL_THRESHOLD = 70

type Phase = 'idle' | 'pulling' | 'ready' | 'refreshing'

/**
 * Pull down at the top of the page and release to refresh (phone layout only). Shows a small
 * label above the screen while pulling; `onRefresh` runs once per release past the threshold.
 */
export function PullToRefresh({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [distance, setDistance] = useState(0)
  const refresh = useRef(onRefresh)
  useEffect(() => {
    refresh.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    let startY: number | null = null
    let pulled = 0
    let busy = false
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      startY = !busy && window.scrollY <= 0 && touch ? touch.clientY : null
      pulled = 0
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (startY === null || !touch) return
      pulled = Math.max(0, touch.clientY - startY)
      setDistance(Math.min(pulled, PULL_THRESHOLD * 1.5))
      setPhase(pulled === 0 ? 'idle' : pulled >= PULL_THRESHOLD ? 'ready' : 'pulling')
    }
    const onEnd = () => {
      if (startY === null) return
      startY = null
      setDistance(0)
      if (pulled < PULL_THRESHOLD) {
        setPhase('idle')
        return
      }
      busy = true
      setPhase('refreshing')
      void refresh
        .current()
        .catch(() => undefined)
        .finally(() => {
          busy = false
          setPhase('idle')
        })
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [])

  if (phase === 'idle') return null
  const label = phase === 'refreshing' ? 'Syncing…' : phase === 'ready' ? 'Release to sync' : 'Pull to sync'
  return (
    <div
      className="pull-indicator"
      role="status"
      style={{ height: phase === 'refreshing' ? 40 : distance / 1.5 }}
    >
      {label}
    </div>
  )
}
