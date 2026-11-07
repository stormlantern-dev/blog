---
title: "Nobody sets up alerts, part 2: a chat that can only propose"
date: 2026-11-30
summary: "How a language model can change an app's alert configuration without ever being allowed to write it: typed tools, proposals a person confirms on the server, a context without third-party text, and what the prompt could not guarantee and the code had to."
tags: [llm, engineering]
draft: false
---

<!--
DRAFT. Prose rules, from the blog-post skill:
- Reader: engineers. They have not read the app's code. Explain every term
  the first time, in one plain sentence, or do not use it.
- No issue numbers, internal file names, paths or resource names. Tool names
  and one trimmed tool definition are allowed (agreed with the author).
- Nothing about holdings, amounts or the author's portfolio. Examples use the
  demo portfolio.
- For every mechanism: what proves what, and what happens when it fails.
- Vendor-neutral where the idea is the subject.
- The author is the only user.
Outline: agreed in chat, 2026-11-07. Sections:
1 configuration by model; 2 typed tools; 3 proposal and confirm on the server;
4 one sentence; 5 no third-party text; 6 keep only what led to a change;
7 what the prompt could not do; 8 testing; 9 what is not done.
-->

[Part one](/posts/2026-11-23-nobody-sets-up-alerts/) was about an alert system in my investing app that never sent an alert, because setting one up meant filling in a form in the system's own terms, and nobody did. What fixed it was a conversation: you say what you want to know, the app drafts the alert, and nothing happens until you confirm it. Google Home and Slack's Workflow Builder settled on the same three steps: the model drafts, you check, a separate step makes it real.

This post is about that last step, and the engineering behind it.

# Letting a model change configuration

An alert rule is configuration. Once it is saved, a job checks it every hour without anyone looking, and it decides what I hear about my money and what I do not. When a rule is wrong, nothing breaks. It stays quiet, or it fires about the wrong thing, and part one was about how long silence can go unnoticed.

A language model gets things wrong in ordinary ways. It can read "tell me if anything drops 8%" as one holding instead of all of them, pick the wrong kind of rule, or misremember a threshold from three messages ago. And it can be steered by text that did not come from me, if any such text reaches it.

OWASP, the security project best known for its list of common web vulnerabilities, keeps a similar list for applications built on language models. One entry is *excessive agency*: a model that can take actions which do damage when its output is "unexpected, ambiguous or manipulated", [whatever the cause](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/). Two of its remedies are the ones this post is about. Have a person approve actions with real impact. And enforce what is allowed in the system the model talks to, rather than trusting the model to decide.

So the rule for this chat is short: the model may propose; only I write. Not as an instruction in its prompt, which a model can ignore, but as a property of the code. There is no path from anything the model says to a saved rule that does not go through a button I press.

The rest of this post is how that holds: the tools the model is given, the confirm the server enforces, the one sentence everything is shown in, what the model is never allowed to read, what is kept afterwards, what the prompt could not guarantee, and how it is tested.

# Tools that can only propose

Most language model APIs let you hand the model a list of *tools*: functions it may ask your code to call, each with a name, a description and a schema for its arguments. The model never runs anything itself. It replies with a request, "call this tool with these arguments", and your code decides what to do with it.

The alert chat gets six tools. Five of them propose a change to an alert rule, and one reports a request the app cannot meet:

- `propose_create_rule`
- `propose_update_rule`
- `propose_pause_rule` and `propose_resume_rule`
- `propose_delete_rule`
- `report_unsupported_request`

There is no tool that saves anything, and no tool that takes a free-form expression. The arguments map onto the four kinds of alert the app already had, and nothing else. An alert the four kinds cannot express is not something the model can improvise; it becomes a new kind of alert, added on purpose, in code.

This is the first tool, trimmed. The app is written in Go and uses [Eino](https://github.com/cloudwego/eino), a Go framework for model applications, but every tool-calling API takes the same shape: a name, a description and a JSON schema.

```go
{
    Name: "propose_create_rule",
    Desc: "Propose a new alert rule. The user sees a preview and must " +
        "confirm it; nothing is created until then.",
    ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
        "rule_type": {
            Type: schema.String, Required: true,
            Enum: []string{"pct_change_abs", "pct_of_portfolio", "price_level", "notable_news"},
            Desc: "What the alert watches for.",
        },
        "position_uic": {
            Type: schema.Integer,
            Desc: "The position_uic of one holding from the holdings list. " +
                "Leave out to watch all holdings.",
        },
        "threshold_pct": {
            Type: schema.Number,
            Desc: "Percentage. 8 means 8%.",
        },
        "min_score": {
            Type: schema.Integer,
            Desc: "1 to 10. An alert is sent only when triage scores it at " +
                "least this actionable. Default 7; higher means fewer alerts.",
        },
        // name, window_minutes, price_level, price_direction
    }),
}
```

The descriptions do two jobs. They tell the model what each field means, in the units it should use. And they tell it the truth about what the tool does, so its reply does not claim more than happened.

A schema only describes what the model should send. It proves nothing about what it does send, so every call is checked in code before anything else happens. The checks are the ones the form uses, plus a few that only matter when a model fills in the fields:

- the holding must be one I actually hold, so an invented or misremembered ID is refused;
- a price level needs a holding, because prices differ per holding;
- a time window is between an hour and a week, because the check runs hourly;
- an update cannot change the kind of rule, and an update that changes nothing is refused.

A call that fails a check creates nothing. The model gets the errors back as the tool's result, in plain words ("position_uic 123 is not one of the user's holdings"), and can correct itself or ask me. A call that passes still saves nothing. It becomes a pending proposal, and the result the model gets back says so: "Nothing has changed, and nothing will until they confirm."

`report_unsupported_request` is the odd one out. It takes two sentences, what I asked for and the closest thing the app can watch instead, and records them. Part one showed what that looks like on screen: "I can't watch for that yet", and an offer of the nearest alert that exists.

# The confirm belongs to the server

A pending proposal lives on the server, in memory, as part of the conversation, with an ID. The card on the page carries that ID, and its Confirm button sends it back. That request, from my signed-in session, is the only code path that writes a rule. The model has no tool for it, and nothing it says can reach it.

This is the whole round trip for one new alert:

<figure class="d2-diagram" role="img" aria-label="Sequence between me, the app, the model and the database: my message goes to the model with my holdings, rules and tools; the model calls propose_create_rule; the app checks it, keeps it as a proposal and tells the model nothing has changed; I get a reply and a card; only my Confirm leads to one database transaction.">
  <img src="/img/diagrams/nobody-sets-up-alerts-confirm.svg" alt="" />
  <figcaption>The model's part ends at step 4, with a proposal that has changed nothing. The database is only touched in step 7, after I press Confirm.</figcaption>
</figure>

The diagram leaves out one detail: after step 4 the app sends the tool's result back to the model, which writes the reply I read in step 5. That reply is text. It can say anything, including that the alert is already active, and it would still change nothing.

That is the first thing the tests prove. In one, a scripted stand-in for the model answers "Done! I've created an alert for drops over 8%. It is active now." without calling a tool. The test checks that no rule, no proposal and no saved conversation exist afterwards. In another, a proposal leaves the rules table empty until it is confirmed, holds exactly one rule after, and a second confirm of the same proposal is refused.

The harder cases are about time. A conversation goes on while proposals are waiting, and two things can make a waiting proposal wrong.

The first is a newer proposal. If I say "make that 7%" before confirming the 8% one, the model proposes again, and the new proposal replaces the old one. The old card is marked Replaced, and confirming it anyway gets "That proposal was already applied or replaced by a newer one."

The second is a change somewhere else. Say the model proposes raising the threshold of an existing alert, and before I confirm I pause that alert from the list on the same page. The proposal was made against the version of the rule I saw at the time. Applying it now would overwrite something the preview did not show me. So each proposal remembers the version it was made against, by the rule's last-changed time, and the confirm checks that inside its transaction. If the rule has changed, nothing is written, and I get "That alert changed since this was proposed. Ask again to see the current version." Databases call this optimistic concurrency: no locks while someone thinks, and a check at the moment of writing.

When a confirm does go through, it writes three things in one transaction: the rule itself, an entry in the rule's change history, and the part of the conversation that led to it. Either all three are saved or none of them is. What exactly is kept of the conversation, and why, is a section of its own below.

One more detail keeps the chat from growing powers of its own. Pausing and resuming from the chat use the same database write as the Pause button on the list. The chat can do nothing the page cannot; it is a different way in, not a different door.
