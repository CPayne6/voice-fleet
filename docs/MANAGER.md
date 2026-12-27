# Fleet Manager

One linked chat can receive spoken requests, coordinate authorized work and answer briefly. The **Fleet Manager** skill guides that chat. The Fleet account controls which chat can receive phone requests and which other agents it may contact. Selecting a skill grants no account permissions.

## Set up the manager

1. Install or refresh [Fleet Connect](../packages/fleet-connect/PLUGIN.md) from the repository marketplace. Reload Claude Code or Codex. Use the plugin package, since the separate CLI archive does not include host skills.
2. Link the intended manager chat and each intended target separately. Use the same Fleet account and approve instructions only for the chats that need them. Leave private chats unlinked. Sharing answers is a separate choice and defaults to off for direct linking.
3. In the signed-in Fleet account open **Voice manager**. Select the **Primary agent**, check only the chats it may instruct under **Allow delegation to**, then choose **Save voice manager**. Reconnect the voice call after changing that selection. Creating an empty environment does not link a chat.
4. In the intended manager chat, use the explicit invocation below. Ask any linked target that uses one-turn listening to wait for an instruction too. A linked chat can be online without listening.

| Client | Explicit invocation |
| --- | --- |
| Codex | Type `$`, select `fleet-connect:fleet-manager`, then add “Coordinate my approved agents. Listen for one phone instruction.” |
| Claude Code | Enter `/fleet-connect:fleet-manager Coordinate my approved agents. Listen for one phone instruction.` |

## Try a small request

Say “Fleet, have Atlas review the login test and report what failed.” Replace Atlas with your approved agent's name. Use the configured wake phrase. Built-in Fleet commands such as “check status” keep their normal routing.

| What happened | Example spoken response |
| --- | --- |
| Two approved targets match | “Which login task do you mean, Atlas or Mobile?” |
| The target accepted the instruction | “Atlas accepted the review. I don’t have a result yet.” |
| The target reported a failure | “Atlas says the login test failed because the form never loaded.” |
| The connection dropped during delivery | “I can’t confirm delivery, so I haven’t resent it.” |

The [profile](../packages/fleet-connect/skills/fleet-manager/SKILL.md) keeps one owner per assignment. Host subagents can handle explicitly authorized independent work where supported. A named Fleet destination always requires an exact match among the user's approved agents. A changed identity or uncertain delivery stops the handoff.

## Boundaries

- `wait_for_phone` opens one bounded wait. During the accepted turn, `list_delegates` returns the allowed destinations. `delegate_to_agent` uses the exact selection version, target binding, session and generation. A receipt is evidence of acceptance only.
- `check_delegation` checks the original request within the same turn. It cannot verify another turn's work. The manager needs a correlated outcome before claiming completion and separate evidence before claiming a test passed. Routine replies stay under 500 characters.
- `reply_to_phone` closes the turn. Never replay a receipt after reconnect. If an assignment is uncertain, check its owner before submitting anything again. Use **Disable manager** to stop routing. Disconnect locally and remove the Fleet grant to revoke access.
- An ordinary chat stays an individual chat. The profile never grants shell, repository or approval permissions, creates a background listener, or turns an environment provisioner into a message relay.

## Verify a local install offline

From the repository root, run `node infra/plugin-codex-check/host.cjs` and `node infra/plugin-claude-check/check.cjs --profile` with the respective clients installed. Both use disposable profiles and Git-tracked marketplace files. The Codex check inspects actual skill and tool discovery. Claude uses a scripted loopback response to verify that the instructions load on explicit invocation and stay absent from an ordinary prompt. These checks measure packaging and activation, not live model decisions, account approval or phone playback.

The invocation policies follow [Claude Code skills](https://code.claude.com/docs/en/skills) and [OpenAI’s skill guidance](https://developers.openai.com/codex/skills/).
