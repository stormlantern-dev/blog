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
