import { useEffect, useState } from 'react'

/** Below this width the app uses the phone layout. The Mac window never gets this narrow. */
export const PHONE_QUERY = '(max-width: 640px)'

const matches = () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches

/** True on a phone-sized screen; follows rotation and window resizes. */
export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setPhone(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return phone
}
