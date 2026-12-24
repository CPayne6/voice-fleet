# Local Fleet Connect

Fleet Connect pairs local Claude Code and Codex sessions with an operator-provided hosted Fleet service. The hosted device ingress, owner authentication and consent must be configured by the operator. The integration has local scripted and hosted acceptance coverage; it does not provision a hosted service or authenticate a provider for you.

Build an installable archive with `npm pack` in this directory, or obtain the `fleet-connect-prototype` artifact and SHA-256 checksum from the main-branch Test and publish workflow. Verify the operator's trusted archive before use. It is not published as an npm package. With Node 22, Git and the chosen signed-in CLI installed, run:

```sh
npx --yes <trusted-archive-url> connect <device-https-origin> <owner-https-origin> codex <absolute-workspace> atlas
```

Additional `provider workspace alias` triples request a fixed group under one owner approval. Open the displayed verification link, inspect the requested bindings and explicitly grant read-only or follow-up access. The client opens the link on the same computer; `--no-browser` prints it for manual use. Device proofs remain local, protected with Windows CurrentUser DPAPI or private POSIX permissions. `fleet-connect revoke` revokes locally; revoke the server grant in Fleet too.

Provider tool access is read-only by default. To allow structured edits in one selected workspace, add `--allow-edits atlas` to the connect command. Repeat the flag for each selected alias you explicitly authorize. The binding also needs the owner's follow-up grant and a hosted device service with the proof-bound authorization endpoint. The model returns exact structured replacements; the client verifies the active binding, applies eligible changes locally and reports fixed check counts without the diff. See [workspace edits](WORKSPACE-EDITS.md) for constraints and a Claude example. Review changes before using them; checks do not establish correctness or run project tests.

Add `--share-answers` only if you consent to bounded provider prose being sent as progress summaries. Common sensitive markers are suppressed, but filtering cannot guarantee removal of every secret. Fixed edit check results are available without answer sharing. Claude has tools disabled and cannot inspect workspace files; Codex runs in a read-only sandbox. Fleet does not automatically send repository files to a provider. No live provider calls are needed for the scripted checks below.

A repeated `connect` resumes only when both HTTPS origins, the complete provider/workspace/alias group, edit permissions and answer-sharing consent match the stored connection. To change any of these, revoke the old grant in Fleet, run `fleet-connect revoke`, then run the updated connect command with `--replace`. The previous protected state is retained privately. An expired pending request first attempts proof-bound recovery of an already claimed grant; if it was never claimed, use `--replace`.

If the local process stops during a provider turn, the outcome is unknown. The client does not replay that turn or accept another follow-up on the interrupted binding. Check the workspace and task history, revoke the old grant, and reconnect. Authorization is checked before and after an edit, but remote revocation can race a local write between checks. Revocation is not an atomic filesystem lock.

From the repository root, run the checks below with real installed Claude and Codex CLIs, Node 22 and Git. They create disposable homes and repositories and use loopback-only scripted provider responses, not user credentials or paid model calls:

```sh
node infra/check-connect-session/clients.cjs
node infra/check-connect-session/edits.cjs
```

The first verifies exact session continuation across process restarts; the second verifies a checked edit and a correction after restart. They do not verify real provider accounts, hosted ingress or a phone. The separate [hosted acceptance fixture](../../infra/hosted-check/README.md) uses simulated providers and a disposable local hosted service.

Normal event ingestion accepts events for five minutes. After a disconnect, the connector can submit completed or failed events through a separate proof-bound delayed route for up to 24 hours, using the original event ID and timestamp; it never reruns the task. A revoked or read-only binding cannot use delayed delivery. An older or unavailable server does not block other bindings, and events expire locally after 24 hours. Progress and other nonterminal events are not replayed. If an edit outcome cannot be confirmed, the binding reports an unknown outcome and blocks further work until revoked and reconnected. A helper-confirmed rollback remains a failed edit. Local state has a bounded size; if persistence fails, the previous readable state is retained.
