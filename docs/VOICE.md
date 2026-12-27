# Voice interaction examples

These are proposed interactions and acceptance checks, not observed behavior. Job names and wording are illustrative. Spoken updates should be concise, vary naturally, and leave space for the user to respond. Ask one question at a time and stop speaking after it. [Google conversation design](https://developers.google.com/assistant/conversation-design/learn-about-conversation); [OpenAI Realtime prompting guide](https://developers.openai.com/cookbook/examples/realtime_prompting_guide).

## Choose a voice manager

In hosted Fleet, open **Connect agents** on your phone. Under **Voice manager**, choose one paired agent with follow-up access. Check the provider, session ID and generation. Select only the other sessions it may instruct, then tap **Save voice manager**. Leave the delegation list empty for direct conversation with that agent. The setting belongs to your account and defaults to off.

Reconnect the headset call after saving. With the selected plugin connected and listening, say “Fleet, investigate the failing tests.” Your wake phrase sends the request to the selected agent. Built-in controls such as “Fleet, check status” and “Fleet, stop speaking” still control Fleet. An explicit “Fleet, tell session scout on paired to check the layout” still addresses that named plugin directly.

Changing the selection invalidates the previous call’s manager access. Revoking any selected binding disables the selection. An offline manager never redirects a request to another agent. Use **Disable manager** to stop forwarding free-form requests. Requests already delivered cannot be recalled.

For a linked chat, enable answer sharing in Fleet Connect if you want the manager to speak its answer. A shared reply goes only to the phone that asked during the same call. It stays out of status summaries and account digests. If sharing is off or the text is filtered, the phone hears a short acknowledgement. Disconnecting before the answer arrives drops that reply.

## Run an agent in a configured environment

Use the authenticated headset call with a [configured environment](CONNECTORS.md). Hosted users see only the environments approved for their account. A launcher such as [AoE](AOE.md) can create an agent. The agent’s own paired Fleet plugin handles all instructions, status and completion reports.

With a configured environment called `lab` and an allowed project called `atlas`, try the following turns.

1. “Fleet, list environments.”
2. “Fleet, describe environment lab.” Listen for allowed projects and permission to create agents.
3. “Fleet, start agent scout on lab for project atlas.” Leave out the task.
4. Listen for Fleet to repeat the agent, environment and project. If correct, say “Fleet, confirm start scout on lab” on the same call within thirty seconds.
5. **Connection pending** means the manager accepted creation. Link Fleet Connect from that exact agent and approve follow-ups for the intended account. A matching name alone cannot link the agent.
6. “Fleet, list sessions on paired.” Use the unique plugin name you just approved, which may differ from the manager name.
7. “Fleet, check session scout on paired.”
8. “Fleet, tell session scout on paired to check the layout.” Wait for the agent’s own result. Instruction acceptance only confirms delivery.

Use the configured wake phrase for changes and confirmations. With manual Send, read-only queries can omit it. A new start request replaces your pending request. Disconnecting or waiting thirty seconds cancels it. Changing the environment grant invalidates a pending confirmation. If creation is uncertain, check the manager before trying again. Duplicate plugin names block follow-ups.

## Live update

**Assistant:** “The dashboard job finished. Want the quick version?”  
**User:** “Yes.”  
**Assistant:** “The changes are ready to review.”

**Check:** A live update identifies the job and its actual state. If it asks a question, the assistant yields the turn and responds to the answer.

## Digest

**User:** “What finished?”  
**Assistant:** “Two jobs finished: dashboard and tests. The deploy job failed. Want details on one?”  
**User:** “The deploy.”  
**Assistant:** “The deploy failed during the build.”

**Check:** The digest reports the available job outcomes accurately, keeps routine updates together, and gives details for the job the user selects.

## Snooze

**User:** “Snooze updates while I finish this match.”  
**Assistant:** “Okay, I’ll hold routine updates.”  
**User:** “What did I miss?”  
**Assistant:** “The dashboard job finished.”

**Check:** Routine updates are held during snooze and can be requested afterward. The assistant does not claim an update was delivered when it was held.

## User interrupts

**Assistant:** “The dashboard job finished, and—”  
**User:** “Wait, did the tests pass?”  
**Assistant:** “Yes, the tests passed.”

**Check:** The assistant yields when the user interrupts and answers the new question using available job information. It does not treat a pause or hesitation as a completed request automatically.

## Failed job

**Assistant:** “The deploy job failed during the build. Want the error?”  
**User:** “Later.”  
**Assistant:** “Okay.”

**Check:** A failure is identified accurately without inventing a cause. The user can defer details; the assistant stops after acknowledging that choice.

For proactive interruptions, urgency and timing matter: a [mixed-methods study of spoken interruptions](https://arxiv.org/abs/2106.02077) found that participants tended to interrupt sooner for urgent information and often chose lower-load moments otherwise. Apply this as design guidance, not evidence that these examples have been validated in games. Listen to sample dialogue aloud during evaluation, as suggested by [Google’s sample-dialog guidance](https://developers.google.com/assistant/conversation-design/write-sample-dialogs).
