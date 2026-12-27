# Voice interaction examples

These are proposed interactions and acceptance checks, not observed behavior. Job names and wording are illustrative. Spoken updates should be concise, vary naturally, and leave space for the user to respond. Ask one question at a time and stop speaking after it. [Google conversation design](https://developers.google.com/assistant/conversation-design/learn-about-conversation); [OpenAI Realtime prompting guide](https://developers.openai.com/cookbook/examples/realtime_prompting_guide).

## Run an agent in a configured environment

Use the authenticated headset call on a private Fleet server with an [AoE environment](AOE.md) configured. Hosted accounts cannot access the server's private environments. Linked chats still use “Fleet, list sessions on paired.”

With a configured environment called `lab` and an allowed project called `atlas`, try the following turns.

1. “Fleet, list environments.”
2. “Fleet, describe environment lab.” Listen for the allowed projects and whether starts and follow-ups are enabled.
3. “Fleet, list sessions on lab.”
4. “Fleet, start agent scout on lab for project atlas to check tests.”
5. Listen for Fleet to repeat the agent, environment and project. If correct, say “Fleet, confirm start scout on lab” on the same call within thirty seconds.
6. “Fleet, check session scout on lab.”
7. “Fleet, tell session scout on lab to check the layout.”

Use the configured wake phrase for changes and confirmations. With manual Send, read-only queries can omit it. A new start request replaces your pending request. Disconnecting or waiting thirty seconds cancels it. Start confirmation is single-use and cannot approve a destructive job. If delivery is uncertain, check the named session before trying again. Duplicate session names block follow-ups.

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
