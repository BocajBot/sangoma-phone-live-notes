# Live Notes for Sangoma Phone

A plugin for the unofficial Sangoma Phone builds that have a **Plugins** page (plugin API 7 or later).
During a call, a small panel in the top right corner of the window keeps

- a **summary** of the conversation so far, rewritten as the call goes on, and
- a list of **requests**: what the caller asks for or reports, and what you say you will do. A request is
  added when it is recognised and is not reworded afterwards; under each one are the details given
  about it (names, devices, software, error messages, times, what was tried), added as they come up.
  A request the call says is already done or no longer wanted is taken off the list (or ticked instead:
  "A request that the call says is done" in the settings).

It is written for IT helpdesk calls. The notes are written by a language model you choose, from the
transcript of the **Call Transcription** plugin, which has to be installed and on.

## Install

```sh
# Linux
git clone https://github.com/BocajBot/sangoma-phone-live-notes "$HOME/.config/Sangoma Phone/plugins/live-notes"
# Mac
git clone https://github.com/BocajBot/sangoma-phone-live-notes "$HOME/Library/Application Support/Sangoma Phone/plugins/live-notes"
```

The folder must be called `live-notes`, as in the commands above. If you cloned or unpacked it under
another name and the Plugins page says `id "live-notes" must match its folder name`, rename the folder
to `live-notes` and press Refresh. (App builds with plugin API 8 also accept the repository's own name,
`sangoma-phone-live-notes`.)

Then switch it on under Plugins → Manage Plugins… and choose a model there, or with the settings button
in the panel.

## The model

| Setting | Meaning |
| --- | --- |
| Where the model runs | **A server you name**: any server that speaks the OpenAI chat-completions protocol (llama-swap, llama.cpp, Ollama, LM Studio, vLLM…). **OpenRouter**: the transcript's text goes to OpenRouter and to the company that runs the model you pick |
| Server address | For a server you name, up to and including `/v1` if it has one, e.g. `http://127.0.0.1:8080/v1` |
| Model | Choose from the list of models the server offers (app builds with plugin API 7), or type a name: as the server lists it; on OpenRouter its id, `maker/model`. The list can be filtered by any words and put in order by name, newest or longest context; OpenRouter's list shows each model's price per million tokens (in and out) and can be ordered cheapest first, counting three tokens in for each one out, which is about what notes use |
| API key | Needed for OpenRouter; a server of your own usually wants none |
| Let the model think before it answers | Off by default. Many models reason at length before answering, which puts the notes many seconds behind. Off asks the model to answer straight away (`reasoning_effort: none`, on OpenRouter `reasoning.effort: none`); a model that refuses that is asked the ordinary way |

A small, quick model is enough: a 4B model on a graphics card brings the notes up to date in two to
three seconds. Each update sends the notes so far and what was said since, not the whole call; when
the call is over, the notes are written once more from the whole transcript.

## When the notes change

The notes are brought up to date when nobody has spoken for a moment, so they do not move while you
listen: after 2 seconds of silence, at most once every 6 seconds (both can be set). If someone talks on
without a pause, they follow after 20 seconds anyway. A request that fails shows in the panel and is
tried again after 20 seconds.

## The panel

It starts in the top right of the window, in front of whatever page is showing; how far from the top
and the right edge can be set. On app builds with plugin API 8 you can put it elsewhere: drag it by its
title and marks show where it can go. Dropped on a side of the window it docks there as a pane, and the
app makes room beside it (along the top or bottom, the summary and the requests sit side by side). The
two marks at the right, top and bottom, make it a small panel in that corner. Dropped anywhere else it
floats there. Drag its edge to make it wider or narrower. Where you put it is remembered, and it grows
with the window's zoom (Ctrl + and Ctrl −).

Tick a request when it is done, remove one that is not a request (× beside it), copy the
notes as text, fold the panel to its title bar, or close it. It comes back with the next call, or from
Plugins → Live Notes.

## Earlier calls

The notes of each call are kept on this computer ("Keep the notes of each call", on by default; notes of
transcription tests are never kept). Open an earlier call on the Transcripts page and press **Notes**
there: the panel shows that call's notes. A call that has none yet, because it was made before this
plugin was on, gets them on request: **Write notes for this call** sends its whole transcript to the
model once. **Write again** does the same anew. Nothing is sent to the model just by opening a call. A
call that comes in takes the panel back for its own notes.

"Also write notes for transcription tests" lets you try it without a call: Call Transcription's **Test
with your microphone** counts as a conversation.

## Tests

`node --test tests/`
