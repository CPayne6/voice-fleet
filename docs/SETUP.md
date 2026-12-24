# Linux server setup

## First deployment

1. Obtain `fleet-linux-amd64` and its checksum from a successful main build. Verify the archive before extracting it. Choose the Android build after reviewing the [private Android trust requirements](ANDROID-PRIVATE.md).
2. Use the [private-only trial](#private-only-cloudflare-trial) to configure routing, Access and TLS before starting the core services on Linux. Configure the separate runner if coding jobs are needed.
3. Start with dashboard validation from an enrolled desktop. For phone testing, review the [Android compatibility gate](#android-compatibility-gate) first, then use the [Android guide](ANDROID.md) for headset permissions and device checks.

## Private-only Cloudflare trial

Use two private hostnames on a domain you control, such as `fleet.private.example.com` for dashboard and API access and `voice.private.example.com` for LiveKit signaling. Start with an enrolled desktop browser. This topology has not been tested against a live Cloudflare organization or Android device.

1. **Prepare the private HTTPS origins.** On the Fleet host, use an HTTPS reverse proxy bound to the stable private IPv4 address on TCP 443. Route the dashboard hostname to `http://127.0.0.1:3210` and the signaling hostname to `http://<FLEET_LAN_IP>:7880`. Preserve the original Host and WebSocket upgrades on both routes. Reject unknown hostnames at the proxy. Forward the dashboard's `Cf-Access-Jwt-Assertion` header to Control without logging it. Use valid, publicly trusted origin certificates for both names. DNS-01 certificate validation can work without exposing HTTP or publishing public address records. Keep TLS verification enabled. [LiveKit ports and TLS termination](https://docs.livekit.io/transport/self-hosting/ports-firewall/) · [DNS-01 validation](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge)
2. **Route via an enrolled client.** Use a separately managed `cloudflared` connector that can reach the proxy and the LiveKit media ports. Add two exact **Private hostname** routes under the tunnel's Routes tab and make sure the connector's private resolver resolves both names to the proxy address. Add a private CIDR route for `FLEET_LAN_IP/32` for ICE media. Leave **Published application routes**, public endpoint DNS records, clientless access and WAN port forwarding disabled. Use a Cloudflare One Client **Traffic and DNS** profile, enable Gateway TCP and UDP proxying, and send these hostname queries to Gateway. In Split Tunnels Include mode, include the media `/32` and the account's configured initial resolved IP ranges for hostname routes. If using Exclude mode, ensure both the media address and initial resolved IP ranges are routed into WARP. Confirm the phone and desktop receive the intended profile and virtual network. [Private hostname routing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-private-hostname/) · [Private CIDR routing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-cidr/)
3. **Protect the dashboard with HTTP Access.** In Access, create a **Self-hosted and private** application for the exact dashboard hostname on TCP 443, including the API and Socket.IO paths. Allow only your account. Enable Gateway TLS decryption for that hostname and trust the Gateway CA on the enrolled desktop. In this mode Cloudflare documents browser cookie login and an application JWT forwarded to the origin. A WARP network-layer session alone does not supply the JWT Fleet requires. Set `CF_ACCESS_TEAM`, `CF_ACCESS_AUD` and `CF_ACCESS_OWNER` for this application. Control must be able to fetch the team's Access signing keys over outbound HTTPS at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`. [Private Access authentication flow](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/non-http/self-hosted-private-app/#authentication-flow) · [Origin JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
4. **Keep signaling and media private.** Use Gateway network policies allowing only your enrolled account and intended devices to reach the two exact SNI names on TCP 443 and the media `/32` on TCP 7881 and UDP 7882, with corresponding denies for other clients. Scope a Gateway **Do Not Inspect** policy to the exact signaling hostname so the LiveKit client sees its origin certificate. Keep the dashboard under TLS inspection. The signaling hostname uses the short-lived LiveKit room JWT issued by Control and must permit a WebSocket upgrade without an interactive Access challenge. Check the effective host and Docker ingress rules restrict proxy and media ports to the connector and any explicitly trusted LAN clients. Keep direct TCP 7880 limited to the proxy and TCP 3210 on loopback. The connector may originate private traffic using its own source address, so enforce client identity and device limits in Gateway. [Gateway hostname policies](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-private-hostname/#option-2-gateway-firewall-policies) · [Gateway TLS policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/http-policies/tls-decryption/) · [LiveKit ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/)
5. **Install the Fleet stack.** Follow [Direct installation](#direct-installation-without-github). After extracting the archive and before creating settings, run the [host inventory](#inventory-the-linux-host-before-setup). Use a clean deployment shell and a fresh Compose project for the trial. Keep `COMPOSE_PROFILES=` and `TUNNEL_TOKEN=` empty in the private, mode-600 `.env` the installer creates. Preflight and installer startup use the same Compose files and read Fleet settings only from this file. Keep the intended Docker context and project name when checking or starting the stack. Clear both tunnel values in any copied settings and confirm an existing project has no running `tunnel` container before reusing it. Set `FLEET_LAN_IP` to the private media address and `LIVEKIT_URL=wss://voice.private.example.com` (substitute your signaling hostname). Complete the Access values from step 3. Before starting the stack, run the command below and confirm `tunnel` is absent from the selected services. The separately managed private connector retains its own credentials.

   ```sh
   node infra/host/compose.cjs config --services
   ```

6. **Verify before enabling voice.** Follow the [private-only deployment checks](DEPLOYMENT.md#verify-the-private-only-route). Keep the desktop trial at dashboard-only until the Access and network checks pass.

### Optional NGINX reverse proxy

The bundled [standalone NGINX example](examples/nginx-private.conf) has one
private HTTPS listener and two exact virtual hosts. Copy it to a private
configuration directory. Replace every `192.0.2.10` with the host's private
`FLEET_LAN_IP`, replace the two example hostnames throughout, and set the paths
to the matching certificate chains and protected private keys. Provision and
renew the certificates independently. The example has no HTTP listener or
automatic certificate issuance.

Validate the dedicated file with `nginx -t -c /absolute/path/to/nginx-private.conf`.
Use it as the configuration of the intended NGINX instance and check actual
listeners for stray default sites. It forwards WebSocket upgrades on both
hostnames, rejects unknown TLS names and mismatched HTTP Host headers, and
passes the Access assertion and dashboard cookie only to Control. The
signaling request still carries the LiveKit room credential. Request and
request-error logs are disabled because signaling URLs can contain room
tokens. Keep upstream and connector logging free of headers and URLs that
contain credentials. [NGINX TLS server selection](https://nginx.org/en/docs/http/ngx_http_ssl_module.html#ssl_reject_handshake) · [NGINX WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)

### Android compatibility gate

The standalone APK signs in through its own WebView, then uses the resulting `CF_Authorization` cookie in a native HTTPS request to `POST /api/voice/token`. Its LiveKit SDK opens a separate WSS connection using the room JWT. The stock APK targets Android API 35 and uses platform certificate trust, which excludes Android **user** certificates. For the private Access trial, follow the [optional local owner build instructions](ANDROID.md#optional-private-access-build) to scope the account's Gateway CA to the exact dashboard hostname. Before voice testing, follow the [private Android guide](ANDROID-PRIVATE.md) to verify that both WebView sign-in and native token fetch succeed with the configured identity provider. Keep certificate verification and Fleet's Access JWT requirement in place. [Android platform certificate trust](https://developer.android.com/privacy-and-security/security-config) · [Cloudflare device certificate deployment](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/user-side-certificates/manual-deployment/)

## Optional operator readiness checklist

From an extracted bundle, inspect the private settings without displaying their values:

```sh
node infra/host/operator-ready.cjs --self-host --config .env
# Hosted mode instead: --hosted --config /etc/voice-fleet/hosted.env
```

The default reads only the specified local configuration. PASS means the indicated local prerequisite is present and structurally valid; it does not establish authentication, connectivity, model health or phone readiness. FAIL identifies missing or invalid prerequisites; UNKNOWN and MANUAL identify checks still needed. Once the stack is running, add `--local` for fixed loopback health checks only. No service is started and no external endpoint is contacted. The self-host probe checks Control with PostgreSQL; hosted mode checks both ingress health and their basic isolation. Run the existing inventory, preflight and readiness checks separately as appropriate. The checklist returns 1 on a failure and 2 when manual or unknown checks remain; it never claims the physical phone is ready.

## Inventory the Linux host before setup

After verifying and extracting the archive, run this on the intended Linux host before creating `.env`.

```sh
node infra/host/inventory.cjs
```

The inventory checks Linux, Node, required tools, Docker Compose and the selected Docker endpoint. It queries Docker only through a Unix socket and reports whether the selected engine is standalone or using Swarm. The bundled installer uses ordinary `docker compose` on a single host. An existing Swarm can reserve the same ports through its routing mesh or host-mode service publications.

The inventory compares the default Control TCP 3210, runner database TCP 55432, LiveKit TCP 7880 and 7881, and LiveKit UDP 7882 against local sockets, Docker container publications and any visible Swarm service reservations. A Swarm worker needs a separate service reservation check on a manager. A TCP or SSH Docker context is skipped. A Unix socket may still forward to another daemon, so run against the engine and host namespace that will run the bundle.

Exit 0 means no reservations were found in the inspected sources. Exit 1 flags a failed prerequisite or a port that needs review. Exit 2 means at least one check was incomplete and no prerequisite failure or reservation was observed. This is a snapshot across addresses on the selected host and engine. A reported port can be in use on another bind address, and a quiet snapshot does not guarantee that the intended address and port will remain available. Run the installer’s preflight after configuring the actual addresses and settings.

## Direct installation without GitHub

Use Linux x86-64 with Docker Engine, Docker Compose v2, Node 22.17 or newer, curl and Git. Place the archive and checksum together in a private, empty directory at `/opt/voice-fleet`. Run as the deployment user.

```sh
cd /opt/voice-fleet
sha256sum -c fleet-linux-amd64.tar.gz.sha256 && tar xzf fleet-linux-amd64.tar.gz
bash infra/host/install.sh
```

The first run creates a private `.env` with generated database and LiveKit credentials and exits. Fill in the Access team slug, audience, owner email, private server IPv4 address and LiveKit WSS origin. New settings leave the bundled tunnel disabled. Set `COMPOSE_PROFILES=tunnel` and a connector token in this file only for a deployment that intentionally uses the bundled tunnel. Keep the generated local image and revision. Run `bash infra/host/install.sh --download-model` to download and verify the speech model, check configuration, build the local image and start the core services. For subsequent starts omit the download flag.

Configure the separate [runner](RUNNER.md) and gateway for coding tasks. Before upgrading, back up PostgreSQL and the private settings. Extract the new bundle separately, preserve the installation path, settings, models and Compose project name, then set `FLEET_TAG` to the new `REVISION` before restarting the services and runner.

## GitHub Actions release

For a successful main build, download the matching `fleet-linux-amd64` GitHub Actions artifact. Check the archive with `sha256sum -c fleet-linux-amd64.tar.gz.sha256` and extract it in a fresh private directory. The bundle includes Compose files, instructions, the gateway, and a packaged Node runner. Copy the release image and commit tag from `image.env.example` into the server settings. Preserve the same Compose project name and database volume on upgrades.

With the bundle extracted at `/opt/voice-fleet`, the included systemd service uses `active-runner/dist/worker-main.js`. The link initially points at the bundled runner. Install Node 22.17 or newer and Git. Skip the source build in the runner guide. A working Docker CLI and internal gateway network are required for provider jobs. Never put credentials in the release archive.

The released image also works with the private-only settings above. The following steps apply only when you intentionally publish dashboard and voice signaling hostnames through a tunnel. End-to-end home server validation is pending. Workers are disabled in the supplied production Compose configuration.

1. On the Linux server, install Docker Engine and Compose. Use the extracted release bundle in a private directory such as `/opt/voice-fleet`. Make the published application image available to the server; authenticate to its registry with read-only access if necessary.
2. Create a Cloudflare Access application for the dashboard hostname, allowing only your account. Create a remotely managed tunnel and route that hostname to `http://control:3210`, and a separate voice signaling hostname to `http://livekit:7880`. Both hostnames must reach the tunnel on the Compose network. Keep the connector token private.
3. Download an English GGML model named `ggml-base.en.bin` into a local model directory, following the [whisper.cpp Docker instructions](https://github.com/ggml-org/whisper.cpp#docker). Create a `.env` in the Compose directory with these values and protect it with `chmod 600 .env`:

   ```dotenv
   FLEET_IMAGE=ghcr.io/owner/repository
   FLEET_TAG=main
   POSTGRES_PASSWORD=<strong-unique-password>
   CF_ACCESS_TEAM=<team-slug>
   CF_ACCESS_AUD=<access-application-audience>
   CF_ACCESS_OWNER=<allowed-account-email>
   COMPOSE_PROFILES=tunnel
   TUNNEL_TOKEN=<connector-token>
   FLEET_LAN_IP=<server-private-lan-ip>
   LIVEKIT_URL=wss://voice.example.com
   LIVEKIT_API_KEY=<unique-livekit-key>
   LIVEKIT_API_SECRET=<strong-livekit-secret>
   WHISPER_MODEL_DIR=/absolute/path/to/models
   ```

4. Start the stack and check local health.

   ```sh
   docker compose -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml config --quiet
   docker compose -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml up -d --wait
   curl --fail http://127.0.0.1:3210/health
   ```

   Confirm an unauthenticated request to the dashboard and `/api/jobs` is rejected, then sign in through Access. Check container logs if the health check or voice connection fails. Whisper listens on control's loopback interface; its inference endpoint is not published.

5. Install the [standalone Android APK](NATIVE.md) and complete the [Android cellular checks](#android-cellular-checks).

6. To process jobs on Linux, follow [runner setup](RUNNER.md). Start with fixture mode on a disposable queue. Provider execution requires a repository, worker image and gateway. These have not been tested live.


## Cloudflare Access, Tunnel and private media

### Public hostnames

- Create a self-hosted Access application for the full dashboard hostname, for example `fleet.example.com`. Allow only your account. Set `CF_ACCESS_TEAM` to the team slug, `CF_ACCESS_AUD` to this application's audience tag, and `CF_ACCESS_OWNER` to the allowed email. The phone signs in on this hostname and uses its Access cookie when it calls `POST /api/voice/token`. [Cloudflare Access setup](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- In a remotely managed tunnel, publish `fleet.example.com` to `http://control:3210` and `voice.example.com` to `http://livekit:7880`. These origins assume the bundled `tunnel` service is on the Compose network. A connector running directly on the same host uses `http://127.0.0.1:3210` for control and `http://<FLEET_LAN_IP>:7880` for signaling. Set `LIVEKIT_URL=wss://voice.example.com` and ensure proxied WebSockets are enabled. The public voice hostname accepts signaling connections. LiveKit authenticates room joins with the short-lived room token issued by control. Keep Access login redirects, service-token requirements and interactive challenges off the voice signaling route. The SDK connects with the LiveKit token and supplies no Cloudflare Access credentials. Scope wildcard Access policies to keep the app hostname protected and the voice handshake free of redirects. [Cloudflare Tunnel FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/) Â· [LiveKit token grants](https://docs.livekit.io/frontends/reference/tokens-grants/)
- Set `COMPOSE_PROFILES=tunnel` and store `TUNNEL_TOKEN` and the LiveKit API key and secret in the server's private `.env` with mode 600. Keep them out of repositories, APK settings, logs and screenshots. Rotate an exposed connector token and disconnect existing replicas as Cloudflare directs. [Tunnel token handling](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/)

### Private media route

- Use a stable server LAN IPv4 address for `FLEET_LAN_IP`. Compose binds the LiveKit ports and advertises that address to clients. Add a private CIDR route for that exact address as a `/32` through the tunnel that can reach it. Enroll Android's Cloudflare One Client (WARP) in your Zero Trust organization and assign a Traffic and DNS profile. Enable Gateway's TCP and UDP proxies. In Split Tunnels Include mode, include the `/32`. In Exclude mode, keep the destination out of the exclusions, including any covering private address range. Narrow any covering exclusion so other private addresses stay excluded, or use a dedicated Include profile. Check that the phone receives the intended profile and virtual network if you use multiple virtual networks. [Cloudflare IP/CIDR setup](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-cidr/) Â· [Split Tunnels](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/route-traffic/split-tunnels/)
- Limit Gateway access to the enrolled user or device, the server `/32`, and TCP **7881** and UDP **7882**. Allow those media ports only from the intended connector and any explicitly trusted LAN clients in effective host and Docker firewall rules. Private traffic can arrive with the connector's source address, so enforce user or device restrictions in Gateway. Keep TCP **7880** restricted to the internal signaling path and any intentional trusted LAN use. Leave WAN port forwarding off for all three ports. The public hostname handles WebSocket signaling. The separate private route handles WebRTC media. [Cloudflare private connector behavior](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/) Â· [LiveKit ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/)

### Android cellular checks

1. Turn off Wi-Fi and connect the enrolled WARP profile over cellular. In a signed-out browser, confirm the app hostname prompts for Access login or denies the request, including `/api/jobs`. Then open the Android app, enter the trusted app HTTPS origin and sign in there. Verify the configured identity provider can complete login in the app WebView.
2. Follow the [Android headset steps](ANDROID.md). Wait for â€œVoice Fleet connected,â€ say â€œFleet, check status,â€ tap **Send**, listen for the reply, and end the session from the notification. This exercises audio and the return path over cellular. If you need to confirm UDP use separately, check Gateway Network logs for allowed UDP 7882 traffic or inspect the selected ICE transport. A successful call can also use TCP fallback.
3. For a sign-in prompt or token request rejection, reauthenticate on the app hostname and check the Access audience and owner email. For a signaling failure, check the voice hostname's DNS, TLS, tunnel origin, WebSocket upgrade and unexpected redirects. If the dashboard and signaling work but the call fails or has no audio, verify the advertised LAN IP, WARP profile and IP route, Gateway TCP/UDP decisions, and host bindings. If cellular works but remote Wi-Fi does not, check for overlapping LAN prefixes. If the app says the voice agent is unavailable, check the [installed Linux stack](#check-the-installed-linux-stack) for internal LiveKit and Whisper readiness. [Cloudflare private network troubleshooting](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/private-networks/)

## Check the installed Linux stack

From the installation directory, run the check with the same Docker context, Compose project name and profile settings used to start the stack.

```sh
node infra/host/readiness.cjs
node infra/host/readiness.cjs --runner
node infra/host/readiness.cjs --gateway
```

The default checks Compose service state, PostgreSQL health, the local control endpoint with PostgreSQL, internal LiveKit signaling and Whisper inference using generated silence. It checks the tunnel container when selected or present. Use `--runner` to check the systemd unit. Use `--gateway` for a provider runner configured with the bundled unit. It includes the runner check and requires read access to `/etc/voice-fleet/runner.env` and inspection access to its rootless Docker socket. It checks the configured local worker image and internal network, plus gateway health, alias and provider marker.

A failed check exits with status 1 and prints only check labels and results. The check starts no services, submits no jobs, joins no calls and makes no provider requests. Access login, private or public tunnel routing, client media routing and live provider authentication require separate verification.

## Rehearse the Linux bundle in GitHub Actions

Run **Linux bundle rehearsal** from GitHub Actions to build the Linux archive from the selected ref, verify its checksum and install it on a disposable Ubuntu runner. The workflow downloads and verifies the production Whisper model, checks the running Compose stack and confirms that anonymous dashboard and jobs requests are denied. The containers and database volume are removed at the end of the run.

The rehearsal also starts the packaged runner in fixture mode with two slots. It checks PostgreSQL heartbeat updates, concurrent job claims, completion evidence and a follow-up in the same workspace. It verifies that the runner removes its heartbeat on shutdown. The rehearsal uses generated local settings with the tunnel disabled. Access sign-in, the private phone route, runner systemd setup and provider execution require separate verification.

## Coordinated registry updates

Use this only with the packaged systemd unit, a running production stack and a trusted GHCR image. Protect the install directory from writes by the runner account. The deployment account needs registry read access, Docker, Node, curl, flock and permission to manage the runner service. Back up PostgreSQL before enabling automatic migrations.

Run `bash infra/host/update.sh` from the installation directory. For automatic updates set `FLEET_TAG=main` in the private settings and replace the old Compose cron job with the following entry.

```cron
*/5 * * * * cd /opt/voice-fleet && bash infra/host/update.sh
```

The updater compares local image IDs, defers when jobs are active, and extracts the runner from the same image as the API. It restarts the API and Whisper together, so active calls can briefly reconnect. It checks API health, internal LiveKit signaling and Whisper inference readiness, and systemd service state. These checks do not verify phone media routing. On activation failure it attempts to restore the previous runtime. Database migrations are not reversed. Keep a known working commit tag for rollback. Review old runner directories and local image tags for disk usage. Changes to Compose files, gateway, systemd units or worker images still require separate deployment.
