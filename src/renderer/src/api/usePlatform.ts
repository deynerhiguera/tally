import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/api/tally-api'
import { useApi } from './useApi'

/** The platform the app runs on, or null until it's known. */
export function usePlatform(): AppInfo['platform'] | null {
  const api = useApi()
  const [platform, setPlatform] = useState<AppInfo['platform'] | null>(null)
  useEffect(() => {
    let current = true
    void api.app.getInfo().then((info) => {
      if (current) setPlatform(info.platform)
    })
    return () => {
      current = false
    }
  }, [api])
  return platform
}
