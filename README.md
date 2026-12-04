<p align="center"><img src="docs/images/readme-hero.svg?v=2" width="960" alt="Turn ChatGPT into Codex-style local coding. Chat On Steroids: Your files. Your terminal. Your ChatGPT plan." /></p>

## Browser-first / standalone Node fork

This branch preserves the browser-workspace changes based on upstream `3bd7441` (2.1.57) and adds a standalone Linux Node.js daemon. The daemon runs MCP and the browser bridge without an Electron/Chromium process. Use the [clean installation and reproduction guide (EN/RU)](docs/headless.md) to build it and pair a fresh Firefox/LibreWolf profile. The download links below refer to **upstream desktop releases**, not the Node daemon.

<p align="center">
  <a href="https://github.com/totec448-spec/chat-on-steroids/releases/latest/download/Chat-On-Steroids-Setup-x64.exe"><img src="docs/images/download-windows.svg" width="208" height="56" alt="Download for Windows x64" /></a>&nbsp;
  <a href="https://github.com/totec448-spec/chat-on-steroids/releases/latest/download/Chat-On-Steroids-macOS-arm64.dmg"><img src="docs/images/download-macos.svg" width="208" height="56" alt="Download for macOS Apple silicon" /></a>&nbsp;
  <a href="https://github.com/totec448-spec/chat-on-steroids/releases/latest/download/Chat-On-Steroids-Linux-x64.deb"><img src="docs/images/download-linux.svg" width="208" height="56" alt="Download for Linux x64" /></a>
</p>

<p align="center"><a href="https://github.com/totec448-spec/chat-on-steroids/releases/latest">All downloads</a></p>

<p align="center"><sub>Independent beta. Use at your own risk and within your provider's rules. <a href="#responsible-use-and-provider-rules">Read the usage notice</a> before connecting.</sub></p>

<br />

<p align="center"><a href="docs/images/demo.mp4"><img src="docs/images/demo.gif" width="960" alt="Chat On Steroids in action: model selection, task plans, live tool results and reusable workers" /></a></p>

<p align="center"><a href="#get-started">Get started</a> &nbsp;·&nbsp; <a href="docs/images/demo.mp4">Watch the demo</a> &nbsp;·&nbsp; <a href="CHANGELOG.md">What’s new</a></p>

<br />

<h2 align="center">Code. Delegate. Keep going.</h2>

<p align="center">
<img src="docs/images/workspace.png" width="960" alt="Chat On Steroids at work: a conversation with live tool results, a task plan, and two workers beside it" />
</p>

**Work on the real project.** Let ChatGPT read and edit files, run tests, keep terminals open and use your desktop. Follow the actual tool results as they arrive.

**Give it a team.** Split independent jobs across workers, then bring their results back. Workers keep their context, so the next task can pick up where they left off.

**Stay in control of long tasks.** Send a correction while work runs. Goal follows unfinished work; Loop keeps working within your brief. Compact & Resume carries the session and worker history into a fresh chat.

<p align="center"><strong>Uses your ChatGPT conversation rather than invoking Codex directly.</strong><br /><sub>ChatGPT Work and Codex share usage limits. Your account’s model availability, usage and context limits still apply. <a href="https://learn.chatgpt.com/docs/pricing">OpenAI usage details →</a></sub></p>

<br />

## What you get

<table>
<tr>
<td width="50%" valign="top">

### When it needs a human, it says so
Some steps only you can do: a sign-in, a USB key, a command it must not run. ChatGPT hands you a **step for you**, with the exact command, the folder and what it expects to see. You run it yourself and mark it **done**; the app never runs it.

<img src="docs/images/step-for-you.png" alt="A step handed to you: the command, its folder and Mark as done" />

</td>
<td width="50%" valign="top">

### Know what your chats are doing, away from your desk
Get a message when a chat finishes, needs you or fails, through the free **ntfy** app or a **Telegram bot of your own**. With Telegram you can open `/chats` (or `/status`), choose a chat, send a message, stop its turn, pause or resume automation, and deny an approval from your phone. Nothing can be allowed remotely.

<img src="docs/images/phone-notifications.png" alt="Phone notification settings with ntfy and Telegram" />

</td>
</tr>
<tr>
<td width="50%" valign="top">

### When a chat is stuck, one row tells you why
Since when, how often the app tried, and every step it took. It turns amber once the app has stopped trying, so you know when it needs you.

<img src="docs/images/why-stuck.png" alt="A chat that could not be recovered: an amber row listing each recovery step with its time" />

</td>
<td width="50%" valign="top">

### Give a project more context, not more access
Add related folders to a project so ChatGPT knows about them. They never become the working folder and never widen what it may touch.

<img src="docs/images/related-folders.png" alt="Related folders dialog listing two context folders" />

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Link your own Telegram bot in a minute
Create a bot with @BotFather, paste its token, and send the shown code to it. Notifications then also arrive in Telegram. ntfy keeps working until you turn its switch off in the phone notification settings, and with "Include chat names and answers" on, either one can carry chat names and answers. In Telegram, tap **Chats** or send `/chats` to open the paged list, then choose a chat and use its buttons. Enable "Let replies send messages to chats" to send instructions; "Include chat names and answers" also shows chat titles and lets you read a preview of the last recorded final answer on demand.

<img src="docs/images/telegram-link.png" alt="Linking Telegram: send the shown /start code to your own bot" />

**Native Telegram topics (opt-in):** send `/topics` in General, or tap **Topics** in the bot help. CoS requests private-chat topics, the sidebar and ordinary callback delivery using [Telegram Bot API](https://core.telegram.org/bots/api); if that method is unavailable, enable Topics in @BotFather first. Sidebar availability depends on the Telegram client and its supported bot settings. Each active, paused or automated bound chat gets its own topic, with a status marker in its title. **Chats** opens a paged list (including idle chats), and `/topics all` syncs up to eight changed topics per pass.

**Work from the phone:** enable **Let replies send messages to chats** to send instructions and **Include chat names and answers** to see names, project choices, plans, answers and recorded images. Tap **New chat**, choose an existing CoS project or **Without project**, open the new topic, choose a model if desired, and send the first task. That first message opens the real ChatGPT chat through the same durable composer outbox as the desktop app. No folder access is granted by choosing a project. Write ordinary messages in a topic to steer exactly that session. The pinned panel (or `/status` for older topics) shows state, queued input, current model, activity and the next-send model; Refresh reads current CoS state. **Plan** reads the actual recorded plan, not an estimated percentage. **Model** offers only the observed catalog and its supported reasoning levels; Automatic leaves selection to the normal composer. An explicit model choice is used for subsequent sends in that topic and waits for a native browser turn if the chat is busy, rather than silently injecting it into a different model. **Automation** selects Off, Goal or Loop for a draft or an existing chat. **Stop**, **Pause** and **Resume** control the actual chat, with Pause/Resume affecting Goal/Loop and Stop requesting the exact running turn's stop. **Workers** shows the prime's own workers, offers exact-turn Stop and a one-use command to message or wake an eligible worker through the existing broker. Remote approval remains deny-only.

**Replies and files:** new recorded authored desktop questions and verified final answers in bound topics are mirrored silently. Telegram-origin questions are not echoed back. While a recorded assistant reply is streaming, CoS sends a bounded, temporary preview with `sendMessageDraft`, when the Bot API supports it; final messages are sent separately. Long finals show up to about 15,600 characters inline, with the full retained text available via **Files → Export answer (.txt)**. Use **Last answer** to retrieve the latest recorded final; this is not a history replay. **History** exports up to 100 recent recorded user/final-assistant messages on request. **Files** also lists recently retained generated-image previews and exactly attributed recorded tool images for explicit download. Send one document, photo or voice message (up to 20 MB) with an optional caption in a topic. It is staged through the existing attachment pipeline and sent as a native ChatGPT attachment. Voice messages are staged as OGG audio attachments; transcription or model audio comprehension is not guaranteed. Albums, video-specific workflows, arbitrary computer-file browsing and unrecovered generated assets are not supported. The cloud Bot API allows uploads up to 50 MB; CoS limits retained image exports to 8 MB. File URLs are restricted to Telegram's own download endpoint.

**Recovery and privacy:** topic bindings, model selections, unsent new-chat drafts and per-topic message admission receipts survive restarts and Compact & Resume; they are scoped to the paired account and bot. The existing permission to send from Telegram is checked again before admission. A new pairing never reuses old mappings. `/topics off` stops syncing and routing native topics without deleting them or their history. Changing the details setting disables native synchronization; explicitly use /topics again to opt in with the new setting. Already delivered names and messages cannot be retracted. Hidden intervals are not backfilled automatically. Recognizable credentials are redacted from outgoing text, but arbitrary secrets and image contents are not reliably detectable, so enable details only when you trust the destination. Telegram controls its own topic ordering and client layout. A definite flood-control response (`429`) pauses writes and retries a refused final-answer part without duplicating acknowledged parts. If a topic or its pinned panel disappears, select its chat in **Chats**: CoS checks the topic, recreates it only after a definite missing-thread response and restores its controls without losing the model or input receipts. Expired buttons reopen current controls; they never repeat an old action. An ambiguous create or send is not blindly retried. Unused drafts, including confirmed empty topics, can be explicitly discarded without deleting Telegram history; a submitted or uncertain opening is not sent again. Use **Refresh** to inspect the opening, **Last answer** to retrieve retained text, and CoS to resolve uncertain delivery. Native previews are best-effort; the write queue is bounded and final text has priority over previews. The computer, CoS and browser connection must be available; control commands and legacy replies older than two minutes are ignored; queued ordinary native-topic tasks can be admitted if their exact current opt-in binding and receipt still allow them, within Telegram's update retention. Ordinary phone notification rules remain unchanged. See [Bot API limits](https://core.telegram.org/bots/faq) and the [mobile validation and local Guix candidate guide](docs/telegram-mobile-validation.md).

</td>
<td width="50%" valign="top">

### Keep chats in projects
Move a chat into a project from its menu or by dragging it, and undo it right away. Chats are grouped by date, and a project's folder is where its chats work.

<img src="docs/images/move-to-project.png" alt="A chat's menu with Move to project and the list of projects" />

</td>
</tr>
</table>

- **Pick the model and effort per chat**, with the same controls ChatGPT offers.
- **Folders you control.** Choose exactly which folders ChatGPT may touch, and what it may do there.
- **Limit how many chats work at once**, so a busy day does not hit your usage in one burst.
- **Command output in a dock.** Watch what a running command prints, read-only, and stop it with one click.
- **Skills, plugins and pets**, 13 languages, light and dark.

<p align="center">
<img src="docs/images/model-picker.png" width="720" alt="Model and reasoning selection" />
</p>

## Responsible use and provider rules

Chat On Steroids is an independent, open-source workspace for coding and other authorized tasks with your own files and tools. It is intended to support productive work within the rules of the services you use. **It is not intended to bypass usage limits, account restrictions or safety controls.**

Use CoS in accordance with OpenAI's applicable [Terms of Use](https://openai.com/policies/terms-of-use/) ([Europe Terms](https://openai.com/policies/eu-terms-of-use/) for the EEA, Switzerland and UK), [Usage Policies](https://openai.com/policies/usage-policies/) and [Service Terms](https://openai.com/policies/service-terms/), plus your workspace's rules and any connected service's terms.

- **Respect limits and access decisions.** Workers, Goal/Loop, Compact & Resume and finish checkpoints organize work; they do not grant extra quota or model access and must not be used to evade rate limits, usage caps or account restrictions. Do not switch accounts, chats, plugins or tunnels to evade a restriction.
- **Respect safety decisions.** Do not use local tools, browser control, plugins or another worker to carry out an action that the provider blocked for safety. A local permission or an enabled MCP plugin is not permission to override a provider refusal.
- **Understand the integration.** CoS connects local tools through MCP. Its browser extension also observes and automates the ChatGPT browser UI and records conversation content locally. This browser integration is not a public ChatGPT automation API. MCP availability does not establish permission for every form of browser automation or recording; OpenAI's terms also restrict automated or programmatic extraction of data or output.
- **Use at your own risk.** Review the rules for your account and intended workflow before connecting, supervise automation and review tool actions and outputs. CoS cannot guarantee policy compliance, continued service access or protection from account warnings, restrictions or suspension. If a workflow is restricted or receives a policy warning, stop that workflow and seek clarification through the provider's support or appeal process.

This notice states the project's intended use; it does not certify compliance or change provider rules. CoS is not affiliated with, endorsed by or approved by OpenAI. The software is provided as-is under the [MIT license](LICENSE); applicable statutory rights remain unaffected. See [Security](SECURITY.md) for local permissions and risks.

<br />

## Get started

1. **Install CoS** and open **Settings → Setup**. It walks you through seven short steps, with pictures of what to click.
2. **Connect your browser** (step 1): load the browser extension in Chrome, Edge or Brave. Setup shows your browser's own extensions page in your language: turn on **Developer mode**, click **Load unpacked** and choose the folder that **Open extension folder** shows. Pairing is automatic. Firefox and LibreWolf use the [matching fork extension](#matching-fork-extension).
3. **Share a folder and choose access** (steps 2–3): the folder ChatGPT may work in, and what it may do there.
4. **Connect Core** (steps 4–7): create a tunnel and a restricted API key at OpenAI, press **Connect**, then add the app in ChatGPT under **Plugins → Add → Add custom MCP server**. [Tunnel setup →](docs/setup.md#tunnel-setup)
5. **Choose a model, write your task and send.**

<details>
<summary>Requirements &amp; installation notes</summary>

Windows 10/11, **macOS 13 Ventura or newer**, or a current desktop Linux. Chrome 125+, current Edge, Brave or Firefox, or LibreWolf on Linux, plus a ChatGPT account/workspace that can create custom MCP apps (availability depends on your plan and workspace policy). [Check account availability](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt).

- **Unsigned beta:** Windows is not publisher-signed; macOS is unsigned and unnotarized. Verify the package against the release checksums. Because of that, macOS asks once after each update for your login password so the new version can open its saved keys ("chat-on-steroids Safe Storage"); choose **Always Allow**. Until you answer, chats and the browser connection wait, and the app says so.
- **Linux:** a Secret Service keyring is required. Prefer the DEB; when unprivileged user namespaces are disabled, the AppImage launcher can fall back to <code>--no-sandbox</code>.
- **Permissions:** choose your approved folders and review capabilities before connecting. Fresh installs enable Core capabilities and two workers; Windows also enables Desktop permissions. Shell commands run with your normal user privileges.
- **Languages:** English, German, Spanish, French, Korean, Portuguese (Brazil and Portugal), Russian, Turkish, Vietnamese, Japanese, and Simplified and Traditional Chinese. Choose one in **Appearance → Language**.
- **After updating:** the Chromium extension updates itself once no chat is busy. If CoS asks you to refresh its apps in ChatGPT, do so; **Automatic plugin refresh** in Settings can do it for you.

</details>

### Matching fork extension

For Firefox or LibreWolf, build the temporary add-on from the installed app. On Guix, run `sh scripts/stage-firefox-guix.sh`. For a different installation, run `npm run extension:firefox:stage -- release/firefox-installed /path/to/installed/resources/extension`. Load or reload the resulting add-on in `about:debugging` and refresh ChatGPT. Repeat after changing the installed app build.

<details>
<summary>Folder and capability settings</summary>

<img src="docs/images/settings.png" width="960" alt="Folder and capability settings" />

</details>

<br />

---

<p align="center"><a href="docs/setup.md">Setup &amp; help</a> &nbsp;·&nbsp; <a href="docs/README.md">Docs</a> &nbsp;·&nbsp; <a href="docs/plugins.md">Plugins</a> &nbsp;·&nbsp; <a href="CONTRIBUTING.md">Contribute</a> &nbsp;·&nbsp; <a href="SECURITY.md">Security</a> &nbsp;·&nbsp; <a href="LICENSE">MIT license</a></p>

<p align="center">Built with our <a href="CONTRIBUTORS.md">community contributors</a>. Thank you to the people behind the code, designs, bug reports and testing.</p>

<p align="center"><sub>Not affiliated with or endorsed by OpenAI. ChatGPT and Codex are OpenAI trademarks.</sub></p>
