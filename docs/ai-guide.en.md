# Generating schemes with AI tools

[中文](ai-guide.md) | English

A scheme is a JSON file. You can have tools like Claude, ChatGPT or Cursor write one from a page, then import it into the app. This document is written for people, but you can also hand the whole thing to an AI as instructions.

## Steps

1. Give the AI three things:
   - this document;
   - the format definition [`scheme.schema.json`](scheme.schema.json), a JSON Schema listing each field's type, allowed values and default;
   - the HTML of the page under test. Copying the relevant part from the browser's developer tools (`<body>` or the area containing the form) is enough; if the page is embedded in an iframe, include the HTML inside the iframe too.
2. Say clearly what it should do, e.g. "Open the login page, log in with the account and password from the variables, wait for the avatar to appear, search for a keyword, take a screenshot". A ready-to-use prompt is below.
3. Save the JSON the AI gives you to a file and check it from the project directory:

   ```bash
   pnpm check-scheme scheme.json
   ```

   It checks the format, whether referenced components / flows / scripts exist, whether sub-flows call each other in a loop, and whether components have selectors. If there are errors, paste the output back to the AI verbatim and have it fix them. If the scheme references packs already on this machine, add `--packs <data dir>/packs`. Exit codes: 0 no errors, 1 errors found, 2 the file can't be read or doesn't match the format.
4. In the app, use "Manage → Import". If the scheme contains scripts or page expressions, they are listed for you to confirm; take a look before importing.
5. Open the browser and go to each page, and check that each component's markers land on the right element. For any that don't, expand it in the left panel and click "Re-pick". Selectors are guessed by the AI from the HTML, and the rendered page may differ. Do a first run with "Observe mode" on.
6. You can also skip importing and run it straight from the command line: `pnpm run-scheme scheme.json --headed`. If it fails, paste the reason for the failed step from `report/report.json` back to the AI.

## File structure

```json
{
  "format": "scheme",
  "version": 1,
  "name": "My scheme",
  "config": { "...": "scheme content, see below" },
  "packs": []
}
```

Every field you leave out of `config` has a default, so only write what you use. Full example: [`examples/login.scheme.json`](examples/login.scheme.json), which searches after logging in and includes a popup rule and a sub-flow.

## Rules for writing schemes

### IDs and references

- Components, regions, variables, flows, steps, scripts and popup rules all need an `id`, unique within their kind. Use short, meaningful strings such as `c-login`, `f-main`, `s3`.
- References always use the id, never the name: `componentId`, `regionId`, `scriptId`, `flowId`, `fromStepId`, `restartFromStepId`, `resumeScriptId`. In the JSON Schema these fields carry a `"ref"` marker saying which kind they point to.
- To reference an item in a pack: `packId:itemId`, e.g. `"flowId": "shop-login:main"`.
- `{{variableName}}` can be used in URLs, input values and text matches; it refers to the variable's `name`. `{{data.xxx}}` refers to runtime data.

### Components (domComponents)

```json
{ "id": "c-submit", "name": "Login button", "selector": "form button[type=\"submit\"]", "binding": { "pattern": "/login", "matchMode": "prefix" } }
```

- `selector` is a CSS selector and must match exactly one element on the page. In order of stability, use: `id`, `name`, `data-*`, `aria-label`, `type` and other attributes, then add hierarchy. Don't use `nth-child`, generated class names (like `css-1x2y3z`) or long paths.
- `binding` is the page binding: the component is only looked for on matching pages. A `pattern` starting with `/` compares only the path, one starting with `http` compares the full URL, and an empty one means all pages. `matchMode` is one of `exact` / `prefix` / `contains` / `wildcard` / `regex`.
- If the element is inside an iframe: `framePath` lists the selector of each iframe level from the top down, e.g. `["iframe#game"]`.
- Buttons drawn on a Canvas are represented with `canvasRegions` (rectangles in relative coordinates). Relative coordinates have to be drawn on the page; an AI can't get them right, so leave them for a person to pick in the app.

### Flows and steps

`flows[].steps` run in order. Every step has an `id`, `type` and `name`, plus optional `timeoutMs` (default 10000, 0 for no limit), `onFailure` (`abort` / `skip` / `retry` / `pause`) and `runIf` (the step is skipped if the condition doesn't hold).

| type | What it does | Main fields |
|---|---|---|
| `navigate` | Open a URL | `url` |
| `click` | Click | `target: { kind: "dom", componentId }` or `{ kind: "canvas", regionId }` |
| `input` | Type into a field | `componentId`, `value`, `clear` |
| `select` | Pick an option in a native dropdown | `componentId`, `option` (its text or value) |
| `upload` | Upload local files | `componentId` (file field or upload button), `files` (one path per line) |
| `pressKey` | Press a key | `key`, a Playwright key name such as `Enter`, `Escape`, `Control+A` |
| `wait` | Wait until a condition holds | `condition`, `pollIntervalMs` |
| `assert` | Check a condition and fail if it doesn't hold; with `onFailure.policy` set to `skip`, the flow continues and the report records a failure (soft assertion) | `condition` |
| `sleep` | Delay | `durationMs`; if `maxDurationMs` is larger, a random value between the two |
| `scroll` | Scroll | `distance` (negative scrolls up), `containerId` (empty for the whole page), `until`, `maxTimes` |
| `screenshot` | Screenshot | — |
| `runFlow` | Call another flow | `flowId`, at most 3 levels deep, no loops |
| `injectScript` | Run a page script from the script library | `scriptId`, `saveAs` |
| `compute` | Run a compute script | `scriptId`, `saveAs` |
| `waitData` / `clearData` | Wait for runtime data / clear runtime data | `key`, `op`, `value` |
| `readText` | Read the text in a Canvas region and save it to runtime data | `regionId`, `mode` (`digits` / `eng` / `chi_sim`), `saveAs` |
| `clickPlan` | Click through a plan produced by a compute script | `key`, `path` |

A flow's `repeat` controls looping: `{ "mode": "times", "times": 5, "intervalMs": 2000 }`, or `"mode": "forever"` together with a `stopWhen` condition.

### Conditions (condition / runIf / detect)

| kind | Holds when | Fields |
|---|---|---|
| `domVisible` | The component is visible | `componentId` |
| `domText` | The component's text / value / attribute matches | `componentId`, `read` (`text` the text / `value` an input's value / `attr` an attribute, with the attribute name in `attr`), `pattern`, `matchMode` (`equals` / `contains` / `regex`) |
| `domCount` | Number of elements the selector matches | `componentId`, `op` (`eq` / `gte` / `lte`), `count` |
| `domState` | Element state | `componentId`, `state` (`enabled` / `checked` / `editable` / `focused`) |
| `urlMatch` | The URL matches | `binding` |
| `data` | Runtime data satisfies a comparison | `key`, `path`, `op`, `value` |
| `script` | An expression in the page is true | `expression`, e.g. `document.readyState === 'complete'` |
| `canvasReady` / `regionColor` | Canvas is ready / region color | `regionId` etc. |
| `regionText` | Text read from the region (OCR) compares as specified | `regionId`, `mode` (`digits` / `eng` / `chi_sim`), `pattern`, `matchMode` (default `contains`) |
| `regionImage` | The region's image template is found on screen | `regionId`. The template (the region's `template`) must be captured in the app; don't write it by hand |

Any condition can take `"negate": true` to invert it. Don't write `script` for anything `domVisible` or `domText` can express: scripts and expressions need a person to confirm them on import, and they're harder to read.

### Variables and accounts

- Values that change, such as URLs and accounts, go in `variables`; steps refer to them as `{{name}}`.
- For passwords use `"kind": "secret"` and leave `value` empty for a person to fill in the app (it's encrypted when saved). Never put a real password in a scheme file.
- Multiple sets of credentials go in `accounts`; each account overrides values by variable id.

### Popups

Popups that often cover the page (cookie notices, ads, announcements) go in `popup.rules`: `detect` is the condition that identifies the popup, and `close` says how to close it (which component to click, or which key to press). Rules apply at any time during a run, so you don't need to put them in a flow.

## Prompt template

```text
You are writing a scheme file (JSON) for a web automation tool. The guide, the format definition and the page HTML are attached below.

Task: <describe it in a sentence or two, e.g. "Open the login page and log in, wait for the home page, search for a keyword in the search box and take a screenshot">

Requirements:
- Output one complete JSON document that strictly follows the format definition, with format "scheme" and version 1. Output only the JSON.
- Selectors may only use attributes that actually exist in the HTML; prefer id, name, data-* and aria-label. Don't use nth-child or class names that look auto-generated.
- Make values that change (URLs, accounts, keywords) into variables; make passwords secret variables with empty values.
- Use domVisible / domText conditions instead of script expressions whenever possible.
- Write all names (scheme, flows, steps, components, variables) in English. Give every step a name describing what it does.

<Attached: full text of docs/ai-guide.en.md>
<Attached: docs/scheme.schema.json>
<Attached: page HTML>
```

## Having AI edit an existing scheme

In the app, use "Manage → Export" (passwords not included), give the exported file and the changes you want to the AI, then check and import the result following the steps above. Importing a scheme with the same name adds it as a new scheme; it doesn't overwrite the original.
