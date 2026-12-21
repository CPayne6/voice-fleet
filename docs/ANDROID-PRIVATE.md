# Private-only Android access

Keep the dashboard, voice signaling and WebRTC media on private routes for
enrolled Cloudflare One clients. Use two hostnames in a domain you control,
such as `fleet.example.com` for the dashboard and `voice.example.com` for
LiveKit. Use private hostname routes and private DNS, with no published
application routes or WAN port forwarding. Follow the
[private-only Linux setup](SETUP.md#private-only-cloudflare-trial) to
configure the routes, Access application and Fleet installer.

## Why the stock APK needs a different trust path

The standalone APK targets Android API 35 and uses Android WebView for owner
sign-in. The native headset service reads the dashboard cookie from Android's
`CookieManager` and sends it to the same origin's `POST /api/voice/token` using
`HttpsURLConnection`. The service then uses the LiveKit SDK with the returned
`wss://` URL and short-lived room JWT. The voice signaling host does not
receive the dashboard cookie.

For a private HTTPS Access application on port 443, Gateway TLS decryption
enables browser sign-in and Cloudflare's signed application assertion at the
origin. Gateway presents a certificate issued by its inspection CA to the
client and validates the origin's certificate separately. Android's API 24+
default app trust excludes user-installed CAs, and the stock Fleet APK has no
custom trust configuration. A successful sign-in in another browser therefore
cannot establish that either Fleet WebView or native token fetch will trust
the connection. [Private Access authentication flows](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/non-http/self-hosted-private-app/#authentication-flow) · [Gateway TLS decryption](https://developers.cloudflare.com/cloudflare-one/traffic-controls/http-policies/tls-decryption/) · [Android network security configuration](https://developer.android.com/privacy-and-security/security-config)

## Candidate design that preserves Fleet's Access checks

| Path | TLS certificate Android sees | Authentication |
| --- | --- | --- |
| Dashboard and native token request on `fleet.example.com:443` | Gateway certificate from one account-specific CA trusted for this exact hostname in an owner-specific APK | Private HTTPS Access with inspection enabled. Fleet verifies the assertion's signature, issuer, audience, expiry and configured owner. |
| LiveKit signaling on `voice.example.com:443` | Publicly trusted certificate from the private TLS terminator | WARP network policy and LiveKit's room JWT. The dedicated signaling hostname uses a Gateway **Do Not Inspect** rule and no browser Access challenge. |
| WebRTC media on the advertised LAN IP | WebRTC media transport, independent of the HTTPS certificate | Private WARP route and TCP 7881 / UDP 7882 restrictions. |

1. Publish each name only through Cloudflare private hostname routing. Apply
   Gateway network policy to the enrolled user or device for the two HTTPS
   names and the exact media IP and ports. Preserve the private route to the
   server's advertised LAN IP, and follow the media details in
   [Voice deployment](VOICE-DEPLOY.md). [Private hostnames](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-private-hostname/)
2. Terminate HTTPS on private listeners using valid certificates for the exact
   hostnames. A publicly trusted CA can issue them via ACME DNS-01 using
   publicly resolvable challenge TXT records while the services and their
   address records stay private. Serve the complete chain, renew before
   expiry, and keep DNS credentials and keys out of source control. Where
   possible, delegate or scope credentials to the challenge records. Public
   certificate transparency logs can disclose the hostname. Keep Gateway
   origin certificate validation enabled for the inspected dashboard.
   [Let's Encrypt challenge types](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge) · [LiveKit TLS deployment](https://docs.livekit.io/transport/self-hosting/deployment/#domain-ssl-certificates-and-load-balancer)
3. Put each TLS terminator on its private path. Pass dashboard requests and
   the Access assertion to control on its internal listener. Preserve WSS
   upgrades on the voice host and forward them to private LiveKit TCP 7880.
   Set `LIVEKIT_URL=wss://voice.example.com` for clients, keeping
   `LIVEKIT_INTERNAL_URL` on the Compose network for the agent. Keep
   Cloudflare's browser Access challenge on the dashboard only. [Gateway HTTP policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/http-policies/) · [LiveKit ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/)
4. Follow the [optional private Access build instructions](ANDROID.md#optional-private-access-build)
   to build and privately sign an owner-specific APK that declares Android
   Network Security Configuration. Bundle only the public certificate for
   the account's selected Gateway inspection CA. Restrict its trust anchor
   to the exact dashboard hostname with subdomains disabled and retain system
   trust elsewhere. Keep redirects to Cloudflare's login hostname and the
   identity provider on system-trusted TLS without Gateway inspection in the
   dedicated phone profile. Keep normal hostname checks and WebView SSL error
   cancellation. Do not opt into the user CA store, install a global trust
   override, or bundle CA private keys. Verify the CA fingerprint through
   the trusted account console and plan an APK update before CA rotation.
   The stock APK retains default Android trust. [Cloudflare user-side certificates](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/user-side-certificates/) · [Android domain-specific trust](https://developer.android.com/privacy-and-security/security-config#CustomTrust) · [WebView SSL errors](https://developer.android.com/reference/android/webkit/WebViewClient#onReceivedSslError(android.webkit.WebView,%20android.webkit.SslErrorHandler,%20android.net.http.SslError))

## If both connections must use only system CAs

With inspection off, the same DNS-01 certificates can cover both private
HTTPS endpoints. Cloudflare then manages private Access sessions in the
Cloudflare One Client. This mode does not supply Fleet's browser-cookie and
signed-origin-assertion flow. WARP enrollment or source IP does not replace
the application identity check. Keep Fleet's existing JWT enforcement in place.

A system-CA-only deployment would require a separately designed private
application sign-in that gives Fleet an independently verified owner session
for the WebView, API, and native token fetch. For example, an identity service
with its own supported private browser sign-in could provide authorization
code with S256 PKCE, strict issuer and audience checks, and an expiring,
same-origin Fleet session. Verify that the issuer itself can authenticate the
owner without relying on the same inspected private Access flow. There is no
such integration in the current APK or server. Do not ship Access service
tokens or shared credentials in the APK.

## Verification before rollout

- On cellular with WARP disconnected, confirm the dashboard and signaling
  endpoints are unreachable. Reconnect the intended enrolled profile and
  confirm both resolve and route privately. Verify an unenrolled device is
  denied.
- On stock Android 15, test the owner-specific APK with no user CA installed.
  Verify WebView owner sign-in, an authenticated native token request and
  Socket.IO updates. A missing, expired or wrong-audience Access assertion
  must still fail at Fleet. In a test profile, a mismatched certificate or an
  unrelated user CA must fail TLS verification.
- Verify the LiveKit endpoint presents the expected public certificate chain
  and completes WSS signaling with a valid room token. Confirm a separate
  WebRTC media connection uses the private route and distinguish TCP fallback
  from UDP by checking the selected ICE candidate or Gateway network logs.
  Signaling alone does not establish media connectivity. Keep cookies,
  assertions, tokens and audio out of verification logs.

The owner-build profile is available for local builds. Live WebView sign-in,
native token fetch, private WSS and end-to-end Android media remain unverified.
