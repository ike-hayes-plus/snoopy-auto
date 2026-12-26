# snoopy-auto

[中文](README.md) | English

A desktop tool for H5 / web test automation and scripted workflows. It clicks DOM elements, and also regions inside a `<canvas>` that have no DOM nodes (H5 games, campaign pages). It waits on conditions, runs in loops, and can run unattended.

![UI reference](docs/ui-reference.png.jpeg)

- Requirements: [docs/requirements.md](docs/requirements.md) (Chinese)
- Technical design: [docs/design.md](docs/design.md) (Chinese)
- Development and testing: [docs/development.md](docs/development.md) (Chinese)

## Download

These links always point to the latest release. Pick the one for your computer:

| Computer | Download | Notes |
|---|---|---|
| Mac (Apple silicon: M1 / M2 / M3 / M4) | [snoopy-auto-mac-arm64.dmg](https://github.com/ike-hayes-plus/snoopy-auto/releases/latest/download/snoopy-auto-mac-arm64.dmg) | Most Macs from recent years |
| Mac (Intel) | [snoopy-auto-mac-x64.dmg](https://github.com/ike-hayes-plus/snoopy-auto/releases/latest/download/snoopy-auto-mac-x64.dmg) | Macs from 2020 and earlier |
| Windows installer | [snoopy-auto-win-setup.exe](https://github.com/ike-hayes-plus/snoopy-auto/releases/latest/download/snoopy-auto-win-setup.exe) | Recommended: adds a Start menu entry and a desktop icon |
| Windows portable | [snoopy-auto-win-portable.exe](https://github.com/ike-hayes-plus/snoopy-auto/releases/latest/download/snoopy-auto-win-portable.exe) | Double-click to run, no installation; works from a USB drive |

- Not sure which chip your Mac has? Open the Apple menu in the top-left corner → "About This Mac". If the "Chip" line starts with Apple M, pick Apple silicon; if it says Intel, pick Intel.
- What's new in the latest release: [Latest release](https://github.com/ike-hayes-plus/snoopy-auto/releases/latest). Need an older version? [All releases](https://github.com/ike-hayes-plus/snoopy-auto/releases).
- "External Chrome" needs Chrome installed on your computer; the built-in browser needs nothing extra.
- Once installed, the app updates itself: it checks at startup and every few hours, downloads new versions in the background, and shows "Restart to update to x.y.z" in the top bar. Click it to switch to the new version; otherwise it installs the next time you quit. The "More" menu shows the current version and lets you check for updates manually. The Windows portable version only tells you a new version is out; you download it yourself.
- The installers are not signed, so the system warns you the first time you open the app:
  - Windows: SmartScreen says "Unknown publisher". Click "More info → Run anyway".
  - macOS: it says the developer cannot be verified. Right-click the app in Finder → "Open". If it says the app "is damaged", run `xattr -dr com.apple.quarantine /Applications/snoopy-auto.app` in Terminal.

## Run from source

Requires Node.js and pnpm; "External Chrome" also needs Chrome installed locally.

```bash
pnpm install
pnpm dev
```

## Build installers

| Command | Output (in `release/<version>/`) |
|---|---|
| `pnpm dist:win` | `snoopy-auto-win-setup.exe` (installer), `snoopy-auto-win-portable.exe` (portable) |
| `pnpm dist:mac` | `snoopy-auto-mac-arm64.dmg` (Apple silicon), `snoopy-auto-mac-x64.dmg` (Intel) |

- The dmg can only be built on a Mac; the exe can be built on Mac or Windows (no Wine needed).
- The version comes from `version` in `package.json`. File names carry no version (so download links always point to the latest release); builds are stored in per-version folders. Configuration: [`electron-builder.cjs`](electron-builder.cjs).
- Official releases are built by GitHub Actions, not locally. Steps: [Development guide · Publishing a new release](docs/development.md#发布新版本) (Chinese).
- The installers are unsigned; for the first-launch system warnings, see [Download](#download) above.

## Usage

The window has three areas: the top bar (shared), the page under test on the left, and the content on the right. The content has two pages, switched at the far left of the top bar:

- **Run**: for everyday runs. The left column, next to the page, has results (today's summary, the dashboard and the analysis mode switch) and the status (balance, today's result, the current decision and the like); the right column has parameters, with rarely used advanced settings collapsed at the end, and the activity feed below. Status, parameters and results are declared by the referenced packs.
  - The activity feed lists the key log entries: decisions and outcomes, entering and leaving, warnings and errors, newest first. The arrow at its top right collapses it to the latest entry, leaving more room for the parameters. Click "Full log and data" for everything, on the Setup page.
- **Setup**: the left column has variables, accounts, components, popups and keep-alive; the right column has flows, with the run log, runtime data and datasets below them (collapsible).

Switching only changes the content; the page view stays put and a running flow is not affected. Schemes with a control panel open on Run, others on Setup; after that, the last page viewed is remembered per scheme.

Drag the divider between the two columns to resize them; the page keeps its displayed size. Double-click to reset. With external Chrome the page is in its own window and the two columns fill the app window. Each section in the left column of Setup folds with the arrow left of its title and stays that way next time; only "Environment and variables" and "Accounts" are expanded by default.

### 1. Open the page under test

Click "Browser" in the top bar, choose the browser (built-in browser / external Chrome), the page mode (H5 / Web) and the device, enter the URL and press Enter, or click "Open" in the top bar.

The resolution can be a device preset, a custom size, or "Responsive" (built-in browser only: the viewport follows the size of the page area, which has a divider of its own, and the page is shown at 100%). The zoom (Fit / 50%–150%) only changes how large the page is drawn in the page area; it is a local preference and is not saved in the scheme. If the chosen zoom doesn't fit, it shrinks automatically until it does. When the zoom is "Fit", the dropdown shows the actual zoom (e.g. "Fit 88%"); when the chosen zoom doesn't fit, it shows "100% → 88%" highlighted in yellow. At startup, if the screen is large enough, the window grows so the whole device fits.

A phone in portrait is taller than a laptop screen, so in the built-in browser's H5 mode the page height follows the window by default and the page is shown at 100% instead of being scaled down (up to the device height; the reported screen size is still the device's). The page height stays fixed while a flow runs and catches up with the window afterwards. If you need the full device height, turn off "Page height follows the window" in the "Browser" panel; the page is then scaled down when the window is too short.

The top bar is always a single row: page switch, scheme, account, browser, run controls, observe mode and status. "Step" is shown on Setup only. In a narrow window the buttons show icons only. "Scripts" is in the top bar on Setup; on Run or in a narrow window, find it in the "More" menu. "Anti-detection", "Anti-detection self-check", "Clear site data", "Show markers" and "Auto-close blocking popups" are always in "More".

Sign-in state is stored locally, separately per scheme and account (encrypted in `logins/` in the data folder), including session cookies and the page's sessionStorage, which browsers normally drop on close. The built-in browser and external Chrome share it, so you stay logged in after reopening or switching browsers as long as the site hasn't expired the login. If a site shows a blank page or loads incorrectly (for example, it cached a stale resource URL locally), use "Clear site data" in the top bar's "More" menu to clear the current scheme's (and account's) data and reload. This also signs you out.

**Anti-detection** (part of the scheme, on by default; switch it in the "More" menu): it makes the browser mimic a real user's environment, for testing a site's risk controls and bot detection. It hides automation traces (`navigator.webdriver`, globals and page elements left by the tool's injected code; patched functions look native), reports CPU cores / memory / screen / GPU according to the chosen device, and adds per-account fixed noise to Canvas / Audio readings. Flows also switch to human-like input: clicks land at a small random offset around the target's center, touches have a press duration and contact size, the mouse moves along a curve before clicking, text is typed character by character, and scrolling uses real wheel / finger swipes. As a result, flows run somewhat slower than without it (about 0.1 s per typed character). The setting is saved in the scheme; toggling it while the browser is open reopens the browser automatically. Device emulation (UA, Client Hints, touch) is independent of it and always applies. "Anti-detection self-check" opens a local detection page in the current browser and runs the techniques sites commonly use; the results are shown on the page and written to the run log (this navigates away from the current page). While markers are shown, the page contains marker-layer elements, so turn markers off when testing anti-detection. There are things it cannot hide; see "Known limitations of anti-detection" below. Read "Responsible use" before using it.

**Network and proxy** (part of the scheme): some sites are only reachable from certain regions, so you can route the browser through a proxy.
- "Network settings" in the top bar's "Browser" panel opens "Network". The left side lists "Direct" and your saved proxies (new, duplicate, delete); click one to use it, and its settings appear on the right ("Direct" has nothing to set). Each proxy has its own address, username and password, expected region, time zone and language. The dropdown next to it switches straight between "Direct" and any proxy; each proxy keeps its settings, so you don't have to edit them back and forth. If the browser is open and no flow is running, switching reopens it with the new settings; if a flow is running, the change applies the next time the browser opens.
- Enter the proxy as `http://host:port` or `socks5://host:port`, with the username and password in their own fields (SOCKS proxies don't support a username and password; use the HTTP port for authenticated proxies). The username and password are stored in the proxy itself, with no separate variable needed. When exporting a scheme you can leave passwords out (they then need to be filled in again after import).
- Direct: no proxy, no exit check; time zone and language follow the system.
- With a proxy, the browser first visits the exit check URL (shared by all proxies; ipinfo.io by default, which sends your exit IP to that service) to find the exit IP and its region. If the check fails or the region doesn't match, the browser closes with an error instead of visiting the target site from the wrong exit. If the proxy can't connect, the page won't open either; it never falls back to a direct connection.
- While the browser starts, the exit is checked and the page loads, a progress bar along the top of the page area shows what is happening (e.g. "Checking exit IP…", "Loading 40ywsm.com…"). With a slow proxy the page can stay blank for a while; this tells you it's still loading.
- A time zone that doesn't match the exit IP is a common risk signal. The time zone can follow the system, follow the exit IP, or be set explicitly. The language (e.g. `en-PH`) sets both the language the page sees and `Accept-Language`. Pages and Workers see the same values.
- With a proxy on, WebRTC goes only through the proxy and won't expose your real local IP via STUN.
- The "Browser" panel shows the current exit (e.g. `PH 203.0.113.7`); the check result is also written to the runtime data `network` (`ip`, `country`, `timezone`, `proxy`, `at`).

### 2. Configure variables

Add URLs and other variables under "Environment and variables" on the Setup page, and reference them as `{{variableName}}` in URLs, bound URLs and input text. Variable types:
- **URL**: appears in the bound URL's "Pick a URL variable…".
- **Text**: plain text.
- **Secret**: masked in the UI (click the eye to reveal) and stored encrypted locally (the key is `secret.key` in the data directory; copy it along with the data directory).
- **Number**: numeric input with optional minimum and maximum.
- **Select**: pick one of the listed options. With "Multiple" on, pick several, or type ones that aren't listed; the value is comma-separated.
- **Library**: pick one library from the script libraries whose names start with a given prefix (e.g. pick a run mode from all `Mode·…` libraries). The description of the selected library can be expanded below the control (collapsed by default); it is taken from the comment at the top of its code; `{Timeout}` in that comment is replaced by the current value of the variable `Fast·Timeout` (or `Timeout` if there is none).

All values are stored as strings; scripts convert them as needed. Compute scripts read variables on every run, so a change made while running takes effect in the next round (including the next round of a sub-flow).

**Accounts**: usernames and passwords are filled in under "Accounts" on the Setup page, not in variables. Add as many as you need and use one at a time (for example, a test account runs out of balance and you need another):
- Flows reference them as usual with `{{username}}` and `{{password}}`, which resolve to the account in use. All other variables are shared by every account, so there is only one place to change them.
- Pick an account in the top bar, or turn on the switch next to it on the Setup page, to use it; the previous one turns off. If the browser is open, it switches to that account's session: sign-in state is kept per account and shared by the built-in browser and external Chrome, so it's still there when you switch back. Switching clears runtime data, and you can't switch while a flow is running.
- If a flow needs a username or password that isn't filled in, you're told before it runs and the run is blocked.
- If something else differs per account (such as a merchant ID), click the person button next to the variable to move it to "Accounts"; the button next to each account field moves it back to a shared variable.
- In older schemes, a username and password kept in variables become the first account when the scheme is opened, together with its sign-in state.
- Once accounts are configured, log lines are prefixed with `[accountName]` (the label, or the username if there is none); scripts can read it as `auto.account` and include it in records.
- When you export a scheme without passwords, secret values in accounts are cleared as well.

### 3. Pick components

Components are the targets a flow acts on or checks. Open the browser and go to the page containing the target before picking. On the Setup page, click a card's name or ✎ to expand it for editing; the card's second line shows its current binding, e.g. "Bound to: /login".

**DOM components** (buttons, input fields and other web elements)
1. Click "Pick with picker". Moving the mouse over the page highlights elements; click the target to pick it. The click while picking doesn't actually trigger anything on the page.
2. The **selector**, **iframe path** (if the element is in an iframe) and **bound URL** (the current page path) are filled in automatically, and the new entry expands.
3. If something is off, edit it by hand or click "Re-pick". You can also click "New DOM" and fill in everything yourself.

**Canvas regions** (an area of a canvas, such as the "Start" button in a game)
1. Click "Draw to pick" and drag a rectangle on the canvas.
2. The **host canvas selector** (which canvas the region belongs to), iframe path, bound URL and region position (as percentages of the canvas, so it stays accurate when the canvas scales) are filled in automatically.
3. An expanded region can be dragged directly on the page and resized with its eight handles. If the page has several canvases and the wrong one was picked, click "Pick" next to "Host canvas selector" and click the correct canvas on the page.
4. You can also set the click point (region center by default), the marker color, and whether to show it on its own.
5. **Image template**: for graphics that move (e.g. a button at a random position), frame the graphic with the region and click "Capture template". From then on, clicking this region first searches the screen for that image and clicks where it's found; the "Canvas region image" condition can wait for it to appear or disappear. The search area can be near the region or the whole canvas, and the similarity threshold defaults to 85%. If the canvas display size changes, the template scales proportionally; rotated or recolored graphics won't be found.

**Bound URL** (both DOM components and Canvas regions have one, in the "Bound URL" field when expanded)
- **What it does**: a component only applies on pages whose URL matches. When it doesn't match, click steps keep waiting until the page matches or they time out, conditions count as not met, and markers aren't shown. This way, when a flow reaches another page, it won't click an element that happens to share the same selector.
- **Which URL to bind**: the URL of the page the component is on. What's compared is the top-level URL in the browser's address bar, even when the component is inside an iframe.
- **How to fill it in** (one of three):
  - The "Current page" button: fills in the current page path, matched exactly. This is the default when picking.
  - "Pick a URL variable…": fills in a URL variable (e.g. `{{url1}}`), matched by prefix with the query ignored. To switch between test and production, change only the variable.
  - Type it by hand.
- **Format**: starting with `/` compares only the path, ignoring the domain, so it works across test and production; starting with `http(s)://` compares the full URL. Anything after `#` is always ignored.
- **Match modes**:

  | Case | How to write it |
  |---|---|
  | A fixed page | `/login`, exact |
  | A path with a changing ID, e.g. `/game/123`, `/game/456` | `/game/*`, wildcard; or `/game/`, prefix |
  | Changing query parameters, e.g. `?token=…` | Check "Ignore query" |
  | More complex rules | Contains, regex |
  | Usable on any page (not recommended) | Leave empty |

Turn on "Show markers" in the "More" menu to see picked components on the page. They only appear once you're on the bound page and the target has loaded, so if a marker doesn't show up, check the bound URL first.

### 4. Build flows

**Record**: with the browser open, click "Record" next to "Flows" and use the page as usual. Clicks, typing and Enter are recorded in order as steps of the current flow, and the components they use are picked automatically (existing ones are reused). Click "Stop" to finish. If the flow has no steps yet, an "Open page" step is added first automatically.
- Input is recorded when you leave the field or press Enter, and repeated edits to the same field keep only the final value. Values typed into password fields go into a secret variable (stored encrypted), and the step uses `{{password}}`.
- Clicks on a canvas create a small region centered on the click point, which you can resize on the Setup page.
- Dropdowns are recorded with the option you picked. File uploads are recorded too, but pages can't see full file paths, so open that step afterwards and choose the file once. Multi-select lists and sliders can't be recorded; the log tells you.
- After recording you usually also want to add "Wait for condition" and "Assert" steps so the flow stays stable when the page is slow.

You can also create flows and add steps by hand:

| Step | Description |
|---|---|
| Open page / Click / Input / Press key | Basic actions; a click target can be a DOM component or a Canvas region |
| Select option / Upload file | Select option works on native dropdowns: enter the option's text or value; use clicks for custom-drawn ones. Upload file can point to the file field, or to a button that opens the file chooser |
| Wait for condition / Assert | Conditions: DOM visible, DOM text / input value / attribute, DOM count, DOM state (enabled, checked, editable, focused), URL match, Canvas ready, Canvas region color, Canvas region image, Canvas region text (OCR), runtime data, page script is true; all can be negated. An assertion whose failure policy is "Skip and continue" is a soft assertion: the flow keeps going, and the run report records it as failed |
| Delay / Screenshot | A delay can have an upper bound, picking a random value in between (e.g. 1000 ~ 5000 ms) |
| Scroll | Scroll the page or a DOM component; can keep scrolling until a condition holds (e.g. the target element appears) |
| Inject script | Apply a script from the script library (see below) |
| Wait for data update / Clear data | Used with runtime data (see below) |
| Read text (OCR) | Read text in a Canvas region into runtime data, such as a balance or countdown; mode can be digits, English or Chinese, and "digits" are stored as a number when they parse |
| Run compute script / Run click plan | A compute script decides whether to act and what to click, then clicks by name (see "Compute scripts" below) |
| Call sub-flow | Runs another flow (from this scheme or a referenced pack); this step completes once it has finished its own rounds (see "Shared packs" below) |

**OCR**: for reading text drawn on a canvas (for text in the DOM, DOM conditions are enough). Frame only the line you want to read for better accuracy. The first time a language is used, its recognition model is downloaded (about 5 MB for English, 2.5 MB for Chinese, from cdn.jsdelivr.net) and stored in `ocr/` in the data directory; after that it works offline. Accuracy depends on the font and background, and stylized game fonts may not read well, so check the recognized results in the log in observe mode first.

Each step can have a timeout and a failure policy (Abort flow / Skip and continue / Retry / Pause for a human). With "Pause for a human", a failed step takes a screenshot, sends a system notification and pauses the flow; after you fix things on the page (e.g. close an unfamiliar popup), click "Resume" to rerun from that step. A timeout of 0 means no limit, which suits waits that can take a long time, like "wait for the next round to start".

Each step also has run controls (in the gray box when the step is expanded):
- **Run condition**: checked before the step starts; if it doesn't hold, the step is skipped. For example, "only place the order if `bet` in runtime data `decision` equals true".
- **Controlled by observe mode**: when "Observe mode" is on in the top bar, these steps are only logged, not performed; other steps run as usual. Use it for critical actions such as real orders or submissions: observe for a while, confirm the flow and its decisions are right, then let it act for real. The log only says "requirements met but not executed" when the run condition holds, so it matches what a real run would do. Toggling it during a run takes effect immediately: if you turn it on partway through a click plan, the remaining clicks are not made, but clicks already made are not undone.
- **Run once per key**: enter a key such as `{{data.round.id}}`; if a step has already succeeded for that key in this run, it is skipped. Even after recovery or a rerun, the same round is never acted on twice.

A flow can run once, a fixed number of times, or loop forever, with an interval between rounds, a stop condition and a **loop start**: the first round runs every step, and later rounds start from the loop start. For example, log in and open the page only once, then loop from "wait for round to start".

### 5. Run

Click "Start" in the top bar to run the flow; you can pause / resume / step / stop. The run log is shown live at the bottom right.

- Configuration changes made while running don't require stopping; they take effect at the start of the next round.
- When a step finally fails, a screenshot is taken automatically; click "View" in the log to open it.
- The log is also written to daily files; click "Log files" in the log's title bar to open the folder. The UI keeps only the latest 1000 entries, so check the log files after unattended runs.
- If the page crashes or hangs, it recovers automatically and reruns the current round.

## Unattended runs

During long runs the page may break (session expired, connection dropped, kicked back to the home page), or it may simply be in a normal long wait. The tool doesn't assume how to tell these apart; you configure that for the page under test.

**Recovery rules** ("Unattended", above the flow's steps on the Setup page):
- Each rule has a condition and a recovery start. The condition can be any condition type: URL matches the login page, a DOM element "Log in again" appears, runtime data (such as `ws.closed`, written by a script on a WebSocket close event), a page script, and so on. When the condition holds, the page is considered broken and execution restarts from the recovery start.
- Different kinds of failure can have different rules. For example, a disconnect goes back only to the "open page" step, while an expired session goes back to the login steps.
- Rules are only checked while executing the loop start and later steps, so "not logged in" during the login process isn't mistaken for a failure. While a step runs, rules are checked periodically in the background; a match interrupts the current step, including waits with no time limit.
- Before recovering, the tool waits for a while; on consecutive recoveries the wait grows ×3 each time (up to 30 minutes). Past the consecutive recovery limit the run aborts, so that frequent re-logins don't get the account flagged by risk controls. The count resets after a full round completes.
- **Automatic account switching** (off by default): check "Allow automatic account switching" under "Unattended", then set a rule's recovery action to "Switch to next account". For example, the condition is runtime data `balance` below the minimum bet, or "Insufficient balance" appearing on the page. When the rule matches, the current account is marked as used up for this run, the tool switches to the next enabled account that isn't used up, in order, and runs from the recovery start (usually the login steps). When all accounts are used up, the run aborts and notifies you. Switching accounts doesn't count toward the consecutive recovery limit, and the count resets after a switch. If the option isn't checked, these rules behave as "Restart".
- **Wait for a human** (e.g. a slider CAPTCHA that appears at login): set the rule's recovery action to "Wait for a human" and the condition to the CAPTCHA appearing (e.g. DOM visible: CAPTCHA dialog). These rules are checked during any step, including login steps before the loop start. On a match, the run pauses and sends a system notification; once you've handled it on the page and the CAPTCHA disappears, it continues automatically from the interrupted step, or you can click "Resume" directly. You can set a maximum wait, after which it aborts, restarts or switches accounts. The tool never solves CAPTCHAs automatically.
- **Escalate to caller**: used in a called sub-flow to mean "this level can't recover". The sub-flow ends there, the step that called it fails, and the outer flow's failure policy or recovery rules take over. For example, a vendor pack's "join table and observe" flow can rejoin a table on its own from the lobby, but when it ends up on another page it escalates to the platform, which starts over from the home page.
- **While a sub-flow runs**: the outer flow's rules are also checked; on a match, the sub-flow ends first and the outer flow recovers. If both levels match at once, the outer one wins. Each level keeps its own count, and all counts reset when the sub-flow completes a full round.
- After recovery, the steps after the recovery start run again. When "Wait for data update" waits for a triggering message, it only accepts writes made after the step starts, so after recovery it waits for a new message instead of acting on the same one twice.

**Idle alert**: when a round runs longer than the set duration without finishing, it writes a log entry and sends one system notification, optionally including a piece of runtime data (such as the latest message), to help you tell a normal long wait from a problem. The alert doesn't interrupt the flow.

**Keep-alive** ("Keep-alive and notifications" on the Setup page):
- While the browser is open, at a set interval (10 minutes by default), it requests a URL from the current page with cookies, or runs a script, so the session doesn't expire from inactivity.
- A non-2xx response, a redirect (optional), or a script that throws or returns `false` counts as a failure.
- Each result is written to runtime data `keepAlive` (`ok`, `status`, `error`, `at`). You can add a recovery rule: `ok` in `keepAlive` equals `false`.

**System notifications**: sent when a flow aborts, a failure is detected, or an idle alert fires; they can be turned off in the same section.

## Handling popups

- **Page popups**: add rules (detection condition + close action) under "Popup closing" on the Setup page. When "Auto-close blocking popups" in the "More" menu is on, popups are closed whenever they're detected during a run. If the thing you're testing is the popup itself, turn the toggle off or set it per step.
- **Native dialogs** (alert / confirm / prompt): in the same section, choose to accept automatically, dismiss automatically, or treat them as step failures.

## Scripts and runtime data

"Scripts" in the top bar opens the script library, where you can start from a template (WebSocket send/receive log, fetch request log, and more). There are four script types:
- **Before page load**: injected into the page under test; good for intercepting WebSocket and fetch. Can be set to inject automatically when the browser opens.
- **Run once now**: injected into the page under test; the return value can be saved as runtime data.
- **Library**, **Compute**: never enter the page under test; see "Compute scripts" below.

Available in scripts:

```js
auto.log('Message received', data);                           // write to the run log (also warn / error)
await auto.set('round', { id: 1024, status: 'open' }, { ttl: 15000 }); // write runtime data, expires after 15 s
await auto.get('round');
await auto.del('round');
auto.pixels(ctx, x, y, 1, 1).data;                            // read raw Canvas pixels
```

With anti-detection on, the browser adds a little fingerprint noise to the Canvas pixels the page reads (pixels at the edges of text and shapes differ in color by 1), and that includes the page's own `getImageData`. When a script needs exact colors, use `auto.pixels`, which always reads the raw pixels.

Runtime data is temporary data for the current browser session: it's cleared when the browser closes and expires automatically. Use it in flows like this:
- The "Runtime data" condition: e.g. `status` in `round` equals `open`.
- The "Wait for data update" step: only accepts writes made after the step starts; good for "wait for the next round to start".
- References: `{{data.round.id}}` in URLs and input text; `data.round.endsAt - Date.now() > 3000` in script conditions.

The "Runtime data" tab at the bottom right shows the current data and how long each entry has left. Limits and details: [Technical design · Runtime data](docs/design.md#9-运行数据) (Chinese).

**Persistent datasets**: records you want to keep long-term (scraped results, action logs, etc.) go into datasets. Datasets are saved to disk per scheme and survive closing the browser and restarting the app:

```js
const bets = auto.dataset('bets');
await bets.add({ id: 'r1024', side: 'B', amount: 20 });   // id is optional and generated if omitted; always stored as a string
await bets.update('r1024', { result: 'win', profit: 19 }); // merge changes by id
await bets.get('r1024');
await bets.list({ limit: 100 });                           // latest 100 records, oldest first
```

The "Datasets" tab at the bottom right lists the current scheme's datasets. Open one to view recent records as a table, export to CSV (opens directly in Excel), or clear it. Limits: [Technical design · Persistent datasets](docs/design.md#91-持久数据集) (Chinese).

## Compute scripts

When you need to make decisions from data (analyzing history, checking whether conditions are met, working out which buttons to click), use a compute script rather than a page script:
- Compute scripts run in an isolated background process, not in the page under test: they don't slow the page down, and they can't access the page or the network.
- On timeout (the step's timeout) or when you click stop, the compute process is killed and recreated automatically next time. Even an infinite loop won't hang the flow.

**Library**: reusable functions; the name is what you reference it by. Export with `exports.x = …` or `return { … }`; libraries can reference other libraries. Click "Load check" in the script dialog to confirm it loads and see what it exports.

**Compute**: run by a "Run compute script" step in a flow; the return value is saved as runtime data (`decision` by default). Available in the script:

```js
data.round                        // snapshot of runtime data at the start
vars.username; account; observing // current account's variable values, current account name, whether observe mode is on
const { score } = lib('scoring'); // reference a library
log('score', s); warn('…');       // write to the run log
await set('signal', { go: true }); // write runtime data
const hist = await dataset('results').list({ limit: 200 });   // read and write persistent datasets; also where: { field: value }, fields: ['field']
await dataset('actions').add({ round: data.round.id, choice: 'A', count: 2, account, observing });
await highlight([{ name: 'Option A', text: '×1' }]);      // highlight a component on the page; flashes twice, then disappears. Optional color: '#22c55e', { ms: 5000 }
await observe();                  // turn observe mode on (same as the top bar switch), effective immediately; scripts can't turn it off
return decide({ plan: [{ click: 'Qty+', times: 2 }, { click: 'Option A' }], reason: 'A three times in a row' });
return skip('no signal');         // decide not to act
```

**Automatic runs**: enter data paths (such as `order.id,order.status`) under "Run automatically when runtime data changes" in the script dialog. While the browser is open, the script runs once whenever any of those values changes, whether or not a flow is running. Use it for records you can't afford to miss: it keeps working while you operate the page by hand or a flow is paused. Decisions from automatic runs are never clicked, so `observing` is always `true`; when one write triggers several scripts, they run one at a time in script list order.

Click "Test run" to run it once with the current runtime data (empty when the browser isn't open).

**Run click plan**: reads runtime data (`decision.plan` by default) and clicks components by name (the name of a DOM component or Canvas region) in order; `times` is the number of clicks `delayMs` the wait before clicking, and `when` a precondition (the name of a DOM component: the click waits until it is visible; if it doesn't appear before the timeout, the step fails and nothing further is clicked). `unless` is the opposite: the item is skipped if that component is already visible (e.g. don't click "expand" when the menu is already open).
- Nothing is clicked when the result is `skip(…)` or the plan is empty.
- The whole plan is validated first. If a name is missing or duplicated, or a count is invalid (1–50 per item, at most 200 in total), the step fails right away instead of stopping halfway through.
- New click plan steps have "Controlled by observe mode" checked by default. In observe mode, the log shows what would have been clicked. A decision made with `decide()` while observing is never clicked, even if you turn observe mode off afterwards; real execution starts with the next decision.

## Dataset stats

The "Stats" page of the dataset dialog computes statistics over all records, without assuming any business fields:
- **Filter**: only count records where a field equals a value, e.g. `observing = false`, `run = some-backtest`.
- **Group by**: group by a field's values, showing counts and percentages, e.g. by result or category.
- **Value**: pick a numeric field to see the total, mean, minimum and maximum; it is also accumulated in record order into a curve, with the cumulative peak and maximum drawdown, e.g. for a win/loss `net`.

## Shared packs

The tool itself only provides general-purpose capabilities and isn't tied to any platform. Reusable pieces for a kind of scenario (scripts, components, popup rules, variables, flows, datasets) are bundled into a **pack**. Several schemes can reference the same pack, and changes to the pack take effect in all of them.

- **Sources**: the app ships with no packs. You get packs by creating or duplicating them in "Manage", installing them from a git repository, importing them from a zip file, or having them installed along with an imported scheme. All of them are editable.
- **Install from git**: enter the repository URL under "Install from git" in "Manage". A repository with `pack.json` at its root is one pack; to keep several packs in one repository, put each in its own top-level folder, and they install and update together. Append `#v1.0.0` to the URL to pin a tag. Installed packs get an "Update" button that pulls new commits (not while a flow is running). The app checks for new commits after startup and every 6 hours: a dot appears on "Manage" and the changes are listed under the pack, but nothing is installed until you click "Update". "Check for updates" checks right away; packs pinned to a tag can't be updated, so to change versions, delete and reinstall. Requires git installed locally; for private repositories, set up credentials in your system first.
- **Zip import and export**: "Export as zip" next to a pack puts it, together with the packs it requires, into one zip file you can send to others; they click "Import from zip" in "Manage", no git needed. A repository's Download ZIP from GitHub imports directly too (same layout as installing from git). Packs imported from zip have no "Update": import a newer zip to replace them; the version changes are listed first, and the old versions are renamed and kept. Packs installed from git aren't replaced by a zip; use "Update". If you're just moving to another computer, export the scheme instead: the scheme file carries the packs it uses.
- **Versions**: `version` in `pack.json` (e.g. `1.2.0`) is the pack's version; `requires` lists the packs it needs and their version ranges, e.g. `{ "shop-base": "^1.0.0" }`, with `"*"` meaning any version. If the local version is outside the range, it's listed as an issue.
- **A pack is a folder**: each pack is a folder under `packs/` in the data directory. `pack.json` holds the pack's content, and script code lives in `scripts/`, one file per script. You can edit them directly in an editor or keep them in your own git repository (just `git clone` into `packs/`). When files change, the app reloads them automatically; if an edit breaks something, it only warns you and keeps using the previous version. "Open packs folder" in "Manage" and the folder button next to each pack open them directly.
- **Code is confirmed on import**: if an imported scheme or pack contains scripts, page expressions or steps that upload local files, they're listed so you can confirm the source is trustworthy before importing.
- **References**: add them under "Add pack" in "Manage". The pack's items appear in each list, tagged with the pack name and read-only. Flows call the pack's flows with a "Call sub-flow" step, and compute scripts use `lib()` to reference its libraries.
- **Entry frame**: which iframe level the pack's contents live in. Leave it empty when the platform opens the game page directly; when the game is embedded in an iframe on the platform, enter that iframe's selector. The pack's locators, page bindings and URL conditions are all relative to this level, so the same pack can serve both kinds of platform. When the entry frame isn't empty, the pack's "inject before page load" scripts are injected into all frames, and each script decides from the URL whether to take effect.
- **Editing a pack**: click "Edit" next to a pack in "Manage". The Setup page switches to that pack's contents, and you pick components and build flows just as in a scheme; click "Back to scheme" at the top to return.
- **Datasets**: datasets declared by a pack are shared by all schemes that reference it, and each record notes which scheme wrote it (you can filter and group by the `_scheme` field in stats). A scheme's own datasets are still stored per scheme.
- **Panel**: a pack can declare a control panel. Once referenced, it is shown on the Run page (each section can declare its `area`: status, params, result or advanced), where you can change variables and watch runtime data and stats; run, stop and observe mode are in the top bar. If the pack declares a dashboard (`panel.dashboard`), today's summary appears under "Results"; click "Open dashboard" for win rate, cumulative curve, group comparison and recent records. Variables changed on the panel are the scheme's variables of the same name.
- **Analysis mode**: when a referenced pack declares `research`, a switch appears under "Results" on the Run page. While it is on, a hidden background page reads its messages without sending anything and stores the data in a local database with no limit. It shares the flow's login session, so both run at the same time. See how each plan does under "Analysis" in the dashboard; the data can be exported as CSV.
- **Glossary**: a pack can define terms in `glossary` in `pack.json` (`[{ "term": …, "text": …, "group": … }]`). "More → Glossary" shows them together with pack variable descriptions, library option descriptions and the app's own terms, and is searchable.
- **Issues**: missing packs, name conflicts and the like are shown next to the scheme name; before a run, only items this run will actually use are reported as errors.

## Multiple schemes

One scheme per project under test. Switch with the dropdown in the top bar; "Manage" lets you create, duplicate, rename, delete, import and export schemes, and manage packs and pack references.

- **Sharing**: an exported scheme file includes the packs it references, and they're installed along with it on import. If the recipient already has a pack with the same id but different content, they're asked whether to overwrite it (the old one is kept under a new name) or keep their local copy; packs installed from git always keep the local version (use "Update"). If a scheme with the same name exists, the import lists what would change and lets you "Overwrite" (default) or "Add as new": overwriting keeps the local observe mode, login state and datasets, fills secrets missing from the file with the local ones, and saves the old scheme in the `schemes` folder. The current scheme can't be overwritten while a flow is running. You can choose whether to include passwords when exporting. Import only accepts exported scheme files.
- **Let AI write schemes**: scheme files are JSON with a schema ([`docs/scheme.schema.json`](docs/scheme.schema.json)). Give it and the page HTML to an AI tool to generate a scheme, check it with `pnpm check-scheme scheme.json`, then import. How-to and prompts: [Generating schemes with AI tools](docs/ai-guide.en.md).
Each scheme's configuration, sign-in state, failure screenshots and datasets are independent. Switching schemes closes the browser; you can't switch while a flow is running.

## Command-line runs

Run one flow from a scheme without the UI, for CI or scheduled jobs (requires running from source, with Chrome installed):

```bash
pnpm run-scheme scheme.json --flow login --report out/report
```

- **Reports**: `report.html` (a single file to open in a browser, with failure screenshots), `report.json`, and `junit.xml` (the test result format CI systems understand).
- **Exit codes**: 0 all passed; 1 something failed (assertion not met, step error, flow aborted); 2 bad usage or a problem with the scheme; 130 interrupted with Ctrl+C (the report is written first).
- **Assertions**: an assertion step whose failure policy is "Skip and continue" is a soft assertion: the flow keeps going, but the result still counts as failed. Steps set to "Pause for a human" are treated as "Abort flow" on the command line.
- **Variables**: `--account name` selects an account; `--var name=value` overrides a variable. For passwords, use `--var-env name=ENV_VAR` to read them from an environment variable instead of putting them on the command line.
- **Data-driven**: `--data data.csv` (first row is column names) or `.json` (an array of objects) runs once per row; column names map to variable names, and the report has one section per row.
- The browser is hidden by default; add `--headed` to show it. Datasets use a fresh temporary directory each run by default; `--state dir` keeps them across runs. `--packs dir` points to packs not bundled in the scheme file.
- Compute scripts run in a worker thread, without the process isolation the app has, so only run schemes you trust.
- OCR models are cached in `~/.snoopy-auto/ocr/` (under `SNOOPY_DATA_DIR` if it's set).
- Output and report language follows the system (Chinese on Chinese systems, English otherwise); set the environment variable `SNOOPY_LANG=zh` or `en` to choose.

## Interface language

The interface is available in Chinese and English and follows the system language by default. Switch it under "More → About → 语言 / Language"; the choice is saved in the settings in the data directory. The environment variable `SNOOPY_LANG=zh` or `en` takes precedence.

## Data storage

| Environment | Location |
|---|---|
| Development (`pnpm dev`) | `<project>/userData/` |
| Installed | `~/.snoopy-auto/` (on Windows, `C:\Users\<username>\.snoopy-auto\`) |
| Custom | Environment variable `SNOOPY_DATA_DIR` |

Configuration, packs (`packs/`), failure screenshots, log files (`logs/`, kept for 14 days, 200 MB at most in total), datasets (`datasets/`) and OCR models (`ocr/`) all live here; don't commit them to a repository. Directory layout: [Technical design · Configuration storage and multiple schemes](docs/design.md#10-配置存储与多方案) (Chinese).

## Known limitations of anti-detection

Anti-detection works by rewriting browser APIs inside the page. Some things can't be changed that way, and strict risk controls may still detect it:

- **Debugging protocol traces**: this tool controls the browser through the Chrome DevTools Protocol (Playwright), which turns on some features that pages can detect indirectly, using publicly known techniques. Eliminating them would require switching to a patched browser automation library, which this tool doesn't do.
- **The built-in browser isn't real Chrome**: it's the Electron engine, which differs from the same version of Chrome in a few APIs. For sites with very strict risk controls, "External Chrome" is closer to a real environment.
- **System-level traits**: fonts are the local machine's (measuring text width can reveal the OS), and under an iPhone identity the speech synthesis voices are also the local machine's (an Android identity reports no voices).
- **Network-level traits**: the TLS and HTTP/2 fingerprints are those of the local Chrome engine, which differ from iPhone Safari; whether the exit IP matches the time zone and language depends on your proxy settings.

## Security notes

- **Debugging port**: both the built-in browser and external Chrome let Playwright take control through a local remote-debugging port. The port is randomly assigned at each launch and listens only on 127.0.0.1, but other programs running on the same machine can still connect to it and control the signed-in pages in the browser (for the built-in browser, the app's own UI as well). Only run this tool on a computer you trust.
- **Passwords**: stored encrypted in the scheme file; the key is `secret.key` in the data directory. This protects against the scheme file or a backup being seen or shared on its own; any program that can read your data directory (as above, programs running locally as you) can still decrypt them.
- **Imported schemes and packs**: their scripts can run arbitrary code (page scripts run in the page under test; compute scripts run in a background window, and that isolation is not a security boundary; on the command line they run in a worker thread with no isolation). Only import and run files from sources you trust.

## Responsible use

This tool is for testing websites and applications that you own or are authorized to test: automated regression, usability checks, and verifying risk-control and bot-detection capabilities.

- Use it only on sites you own or have explicit permission to test, and comply with the target site's terms of service and the laws where you are.
- Do not use it to bypass access restrictions on other people's sites, for bulk registration or purchase sniping, for faking traffic or engagement, for scraping protected data, for impersonating other people's accounts, or for similar activities.
- Anti-detection and human-like input exist to make test environments closer to real users, not to circumvent other people's security measures.

Users bear sole responsibility for the consequences of using this tool.

## License

[Apache-2.0](LICENSE), Copyright (c) 2026 Ike.
