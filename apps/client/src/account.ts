import { useEffect, useState } from 'react'

type Account =
  | { state: 'loading' | 'unavailable' }
  | { state: 'authenticated'; email: string }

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
          const data: { authenticated?: unknown; email?: unknown } | null = await response.json()
          if (data?.authenticated === true && typeof data.email === 'string' && data.email.trim()) {
            next = { state: 'authenticated', email: data.email }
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
