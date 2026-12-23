export function hostedOrigin(value) {
  if (!value) return null
  let url
  try { url = new URL(value) } catch { throw Error('FLEET_HOSTED_ORIGIN must be an HTTPS origin') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash || url.origin !== value || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(url.hostname)) throw Error('FLEET_HOSTED_ORIGIN must be a canonical HTTPS DNS origin without a port or path')
  return url.origin
}
export function appLinkFilter(value) {
  const origin = hostedOrigin(value)
  if (!origin) return ''
  const host = new URL(origin).hostname
  return `<intent-filter android:autoVerify="true"><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="https" android:host="${host}" android:path="/device"/></intent-filter>`
}
