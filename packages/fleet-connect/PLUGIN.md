# Fleet Connect plugin

## Link the current chat

Install `fleet-connect@fleet` from the repository marketplace in Claude Code or Codex. Reload the plugin or reopen your client. This beta requires Node.js 22 and a compatible local client.

Ask Fleet Connect to link the current chat. Fleet opens the access request directly. Operators must set the device HTTPS origin through the plugin environment (`FLEET_DEVICE_ORIGIN`) or package a pinned `fleet-service.json` with a `deviceOrigin` field. If configuration or discovery fails, the chat reports an error and no browser opens. Review the provider and generated chat name and choose read-only access or permission to send instructions. A hosted service may first ask you to sign in. Development uses a dedicated Chrome profile that trusts only the temporary development certificate in addition to normal browser trust.

The enrollment identifies the provider and a stable generated chat name. Fleet keeps the workspace path and native conversation ID on the computer. Direct linking leaves answer sharing off. An existing matching grant can reconnect without opening the browser. Check status to confirm the link. A pending or interrupted status does not mean the chat is connected.

Ask the chat to wait for one phone instruction, or explicitly request “Keep listening for 15 minutes.” The latter requires the host to continue making tool calls. Ask it to stop listening to end the waits. Disconnect ends the local connection. Revoke the owner grant in Fleet before switching accounts. For a persistent process independent of an open chat, see [continuous manager mode](../../docs/MANAGER.md#continuous-manager-mode).

## Coordinate other agents

Choose the optional [Fleet Manager profile](../../docs/MANAGER.md) in one approved chat. In Codex, select `fleet-connect:fleet-manager` from the skills menu. In Claude Code, enter `/fleet-connect:fleet-manager`. The profile grants no permissions. Regular chats continue to use Fleet Connect.

## Manual setup and new sessions

To start a **new Fleet-managed session**, choose Connect and explicitly select the workspace. In an unconfigured installation this advanced flow offers **Use your own Fleet server** for entering a trusted device HTTPS address. These flows keep local setup and approval in one tab. Review connection settings, workspace and exact origins before continuing. You can opt into answer sharing here. Approval is still required for a new grant.

An existing chat retains its own normal workspace and tool permissions. Phone requests do not approve tools, grant permissions, or authorize destructive operations; the chat must follow its ordinary approval and safety rules. The plugin does not execute phone-supplied shell commands. Claude Code's local hook binds each operation to its current session and workspace; Codex requires a host-provided thread ID. If host identity is unavailable, linking fails closed. An interrupted or uncertain result must be checked before reconnecting; it is not replayed automatically. Answers are shared only if selected in local setup, and may contain sensitive material.

The local package includes its Fleet SDK dependency and does not require `npm install` in the plugin folder. Local stdio support and a compatible Node executable are required. Isolated scripted-provider checks verified Claude Code 2.1.104 hook-to-MCP session correlation and Codex CLI 0.179.0 host-thread correlation; other versions and desktop clients require their own validation. These checks do not establish `/clear` behavior, a real provider account, or a physical phone. Plugin installation and availability differ by client; this beta does not provide automatic permissions or public-directory distribution. Official package references: https://code.claude.com/docs/en/plugins/create-marketplace and https://developers.openai.com/plugins/build/plugins.
