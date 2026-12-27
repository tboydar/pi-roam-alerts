# Alerts

正體中文說明在[專案首頁](https://github.com/tboydar/pi-roam-alerts#readme)。

Web Push alerts on your phone and your desktop when an agent needs you, fails or finishes, also with Pi's page closed.

## For people

Your settings → **Alerts**:

- **Turn on** signs up the browser you are in. It asks for permission only then.
- **Your devices** lists every browser that gets your alerts: send it a test, or remove it.
- **Alert me when** has a switch each for: an agent needs you (a question, a secret, a sign-in), fails, finishes.
- **Hide details** leaves the session's name and the first line of the answer or question out.

Each device gets its alerts in the language its Pi page showed last: English or Traditional Chinese.

A tap opens the session, in a page already open where there is one.

You get no alert for a session that is open and visible on any of your devices, for a subagent's own finish or failure
(a request a subagent raises does alert: it waits for you), when someone stops a run, or for work shorter than 30
seconds (`FINISHED_AFTER_MS` in `contract.ts`). When an agent asks you something and ends its turn, only the question
alerts. A session's newer alert replaces its older one.

It needs https (or this machine itself). On an iPhone or iPad it needs Pi on the Home Screen. Pi must reach the
browser's push service on the internet (Google for Chrome and Android, Microsoft for Edge, Mozilla, Apple).

**An agent can send you one too**, with its own words, when you ask it to ("alert me when the build is green"). It comes to
all your devices, also while you look at the chat. A session may send ten in ten minutes. Pi's Settings → **Alert
messages** switches this off.

## How it works

- `worker.ts`, in each session's worker, sees a run end (Durable's `onRunEnd`, called once, never again after a
  restart) and a request's card placed, and reports it to the server.
- `sender.ts` remembers each event before sending it, then checks per person: their switches, that they may read the
  session (write in it, for a request), that they aren't looking at it, that the device is still signed in.
- `push/` is Web Push on Node's crypto alone: RFC 8291 (encryption), RFC 8292 (VAPID), RFC 8030 (delivery).
- `service-worker.ts` is a worker of its own under `/x/tboydar.alerts/push/`. Pi's `/sw.js` is untouched.

## Security

- The server's private key is made once and kept in Pi's vault, bound to the plugin's "Alerts" thing. It reaches no
  page, log or tool. If the vault loses it (a restore without its key), a new one is made and every device has to be
  turned on again.
- The server calls an address a browser gave it, so that has to be https, on the default port, with a public name; at
  every connection each address the name resolves to must be public. Redirects are not followed.
- A push service sees when an alert is sent, its size and this Pi's address (the contact RFC 8292 asks for), never its
  text. A lock screen does show the text: an answer's first line is whatever the agent wrote.
- A browser signed out of Pi gets no more alerts.

## For agents

`tboydar__alerts__tools__send({ text, title? })` (`text` up to 300 characters, `title` up to 80) answers
`{ devices: [{ name, problem }], note }`: an empty `problem` means the push service took it.

## For other plugins

`pi-roam-alerts/contract.server` exports `AlertSources` and `PluginAlerts`; `pi-roam-alerts/contract` has the shared
types. The package is prepared for npm but not published yet, so depend on it through git for now.

A server facet registers a source with `self.contribute(AlertSources, { id, name: { en, "zh-Hant" } })`: the id is
unique across all plugins, each name is 1 to 80 characters, and a facet contributes to `AlertSources` once. A repeated
or invalid entry is skipped and reported, and does not show up in the settings page.

From server code, `const alerts = await ctx.get(PluginAlerts, {});` sends with
`alerts.send({ source, person, title?, text, path }, ctx)`:

- `source`: a registered source id.
- `person`: the one person to notify; the caller decides who may see the content.
- `title`: up to 80 characters; without one the source's name in the device's language is the title.
- `text`: up to 300 characters.
- `path`: a path on this site (`/` first, not `//`, no backslash or control characters).

The person's "Hide details" choice replaces title and text with "Pi" and a localized generic line. Only the person's
signed-in devices with alerts on get it, each in its own language. The answer is `{ kind: "disabled" }` when the person
turned this source off (nothing sent or counted), or `{ kind: "attempted", devices: [{ name, problem }], note }`: an
empty `problem` means the push service took it, a gone or signed-out device is removed and reported, and no devices
gives an empty list with a note.

Each person has a switch per source under "Notifications from other plugins" at the end of Settings → Alerts, on by
default. The choice is kept across restarts, survives a source being removed and added again, and goes with a deleted
account. Each source may send ten notifications in ten minutes across all people; invalid or disabled calls do not
count, a valid call with no devices does, and a restart starts a fresh allowance. The agent tool has its own allowance,
apart from these.

## Origin

Split from [jan-bures/pi-roam-plugins](https://github.com/jan-bures/pi-roam-plugins) (`alerts`, at commit `b8b2aee`),
MIT, © 2026 Jan Bureš. Not affiliated with that project or with Earendil, the makers of Pi Roam.
