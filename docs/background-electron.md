# Legacy browser-first Electron background mode

For the standalone Node.js daemon without Electron, see [headless.md](headless.md). This guide describes the older Electron-based fallback.

This snapshot is based on upstream commit `3bd744155fc2254207587144e4b5a9cb2418defa` (2.1.57). It preserves the local browser-first changes, including workspace controls in ChatGPT, message queue and workflow planning, extension-owned folder permissions, separate Firefox/LibreWolf worker windows, worker opening/redeem and account-readiness fixes, and the optional wake-prime-on-completion behavior. The native Electron process still runs in the background; this is not a no-GUI server or a headless browser. The desktop Settings remain accessible from the tray.

## Build on a new Linux PC (x64)

Requirements: Git, Node.js 22+ (the original development machine used 26.12.1), npm, a Linux desktop with a working Secret Service keyring, and Firefox/LibreWolf 140+ (prefer the same Firefox-family browser as the original setup: LibreWolf). Build dependencies and downloads are described in [CONTRIBUTING.md](../CONTRIBUTING.md). Use your own authorized ChatGPT account and MCP setup.

```sh
git clone --branch headless https://github.com/fxmfxmfx/chat-on-steroids.git
cd chat-on-steroids
npm ci
npm run typecheck
npm run dist:linux:x64
npm run extension:firefox:stage -- release/firefox-headless-fork
```

The Linux package is built in `release/`. The matching Gecko extension is staged in `release/firefox-headless-fork/`. The staged files come from the same source as the app. For development, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `release/firefox-headless-fork/manifest.json`. Temporary installation must be repeated after restarting Firefox. For persistent distribution, use a properly signed Gecko add-on; staging alone does not sign it. Do not install an upstream add-on over the fork. The upstream staging script includes the upstream add-on update URL: disable automatic updates for this add-on if installed persistently, or build/sign a separate fork identity. Do not disable browser security globally.

## First launch and pairing

1. Make the built AppImage executable (`chmod +x release/Chat-On-Steroids-Linux-x64.AppImage`). On systems without AppImage/FUSE support use the packaged DEB or follow the platform's AppImage documentation.
2. Launch once with the desktop window visible to finish setup:

   ```sh
   COS_BROWSER_WORKSPACE=1 COS_GUIX_MANAGED=1 ./release/Chat-On-Steroids-Linux-x64.AppImage
   ```

   The existing `COS_GUIX_MANAGED=1` flag suppresses upstream desktop update checks, so they do not replace this snapshot. It does not configure the Gecko add-on updater.
3. In Settings → Setup, pair your own browser and configure your own tunnel/restricted API key/custom Core MCP app using [the setup guide](setup.md). Select **Mozilla Firefox** in ChatGPT browser settings (this fork recognizes LibreWolf on Linux). Sign into ChatGPT in that browser. Approve only the local folders and capabilities you intend to expose.
4. Quit CoS completely via the tray. Launch the same build in background mode:

   ```sh
   COS_BROWSER_WORKSPACE=1 COS_GUIX_MANAGED=1 ./release/Chat-On-Steroids-Linux-x64.AppImage --background
   ```

   The desktop window stays closed, but the tray, connector and local bridge remain available. On a new machine the connector still needs successful setup; background launch does not create an account or credentials.
5. Open a normal ChatGPT conversation in the paired browser. Open the companion gear, enable **Workspace**, and open the Workspace controls. When prompted, select the newly generated local `browser-workspace.key` file from the CoS Electron user-data directory (normally under `~/.config/` on Linux). Use the extension's own file chooser, not the ChatGPT composer. If the file is absent, confirm that the process was started with `COS_BROWSER_WORKSPACE=1` and that no older CoS process was already running. The extension also has a private Permissions window for approved folders.
6. The first message in a new conversation uses the ordinary ChatGPT send; Workspace queueing is available in an existing recorded conversation. Native uploads and explicit app mentions retain the ordinary send path. Check queue, plan and worker controls with a harmless test conversation and a disposable approved folder.

## Reproduce the original non-secret settings

These are the relevant observed preferences, not a copy of the original profile. Set them in Settings; do not overwrite a new machine's config with an old one.

| Setting | Original value |
| --- | --- |
| ChatGPT browser | Firefox (LibreWolf supported) |
| Language / theme | Russian / dark |
| Planner backend | ChatGPT |
| Multi-agent enabled | On |
| Max workers per family | 5 |
| Global worker cap | 0 (no additional cap) |
| Wake prime on worker completion | On |
| Wait for sub-agents | Off |
| Auto worktrees | Off |
| Recover agent tabs / archive worker chats | Off |
| Background chats / minimize to tray | On |

Worker counts are local scheduling preferences, not extra account quota. Keep authentication, folder grants and capability permissions appropriate to the new user's needs; no need to loosen access controls to match another person's machine.

## Verification

```sh
npm run typecheck
npm run verify:privacy
npm run verify:notices
npx vitest run test/agents.test.ts test/bridge.test.ts test/chatgpt-dom-input.test.ts test/content-script.test.ts test/extension.test.ts test/firefox-extension-package.test.ts test/mcp.test.ts test/session-input.test.ts
```

Check that the tray remains active with the desktop window closed, browser Workspace is visible in an existing conversation, permissions list and grant/revoke work for a disposable folder, queue sends do not duplicate, and an authorized worker opens in a separate Firefox/LibreWolf window. Enable Wake prime on worker completion only if desired. A fresh sign-in and end-to-end account test are required on the recipient's machine; successful builds/tests do not prove that the live ChatGPT website or connector access will behave identically for every account. Respect provider usage limits, safety decisions and the [responsible-use notice](../README.md#responsible-use-and-provider-rules).

## Что сделать на другом ПК

1. Клонировать ветку `headless` и выполнить команды сборки выше. На Linux x64 сборка создаст AppImage, а отдельная команда — папку расширения Firefox/LibreWolf.
2. Установить расширение через `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `manifest.json`. Временное расширение нужно загружать заново после перезапуска браузера; постоянная установка требует подходящей подписанной сборки. Не подменять форк оригинальным автообновлением.
3. Первый раз запустить AppImage с `COS_BROWSER_WORKSPACE=1 COS_GUIX_MANAGED=1` без `--background`, пройти Setup, выбрать Firefox, подключить собственный аккаунт и MCP, разрешить нужные папки. В разделе Workers включить Wake prime on worker completion и при необходимости выставить пять воркеров на семью.
4. Полностью закрыть приложение через трей и запустить той же командой с `--background`. Electron останется в фоне; основная работа — в обычной вкладке ChatGPT.
5. В существующем записанном чате включить Workspace через шестерёнку дополнения. При запросе выбрать локальный файл `browser-workspace.key`, сгенерированный именно на новом ПК. Окно Permissions позволяет управлять доступом к папкам.

Не копируйте чужие `config.json`, `secrets.bin`, `browser-workspace.key`, cookies, записи сессий, токены MCP или браузерные профили. Каждый пользователь самостоятельно входит в аккаунт и выдаёт локальные разрешения. Исходники и lockfile воспроизводят функциональность, а не чужую авторизацию или историю переписки.
