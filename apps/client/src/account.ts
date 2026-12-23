import { useEffect, useState } from 'react'

type Account =
  | { state: 'loading' | 'unavailable' }
  | { state: 'authenticated'; email?: string; copilot: boolean }

export function useAccount() {
  const [account, setAccount] = useState<Account>({ state: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    async function loadAccount() {
      let next: Account = { state: 'unavailable' }
      try {
        const response = await fetch('/api/account', {
          credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal,
        })
        if (response.ok) {
          const data: { authenticated?: unknown; email?: unknown; ownerMarker?: unknown; capabilities?: {copilot?: unknown} } | null = await response.json()
          if (data?.authenticated === true && (typeof data.email === 'string' && !!data.email.trim() || typeof data.ownerMarker === 'string' && /^[a-f0-9]{64}$/.test(data.ownerMarker))) {
            next = { state: 'authenticated', email: typeof data.email === 'string' && data.email.trim() ? data.email : undefined, copilot: data.capabilities?.copilot === true }
          }
        }
      } catch {
        // Account controls stay hidden when the owner session cannot be verified.
      }
      if (!controller.signal.aborted) setAccount(next)
    }
    void loadAccount()
    return () => controller.abort()
  }, [])
  return account
}
