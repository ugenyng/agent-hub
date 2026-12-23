<div align="center">

<img src="docs/images/banner.png" width="860" alt="Agent Hub: the lighthouse logo and the app window with a list of agents">

# Agent Hub

**One window for the AI agents, services and scripts that run on your Mac.**

See what is running, what went down and what it was doing, then restart it in two clicks.

[![CI](https://github.com/ugenyng/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ugenyng/agent-hub/actions/workflows/ci.yml)
![macOS 13+](https://img.shields.io/badge/macOS-13%2B-3b8cff)
[![MIT License](https://img.shields.io/badge/license-MIT-12295f)](LICENSE)

</div>

## Why

Background agents fail quietly. A bot stops at night, a nightly job never starts, a feed freezes, and you find out days later. Agent Hub watches them all from one list and tells you the moment something changes.

## What it does

<p align="center"><img src="docs/images/overview.png" width="860" alt="Overview: one agent needs attention, system load, and live metrics of six agents"></p>

- **Live status.** Checks launchd jobs, ports, web pages, scripts and folders, by default every 20 seconds.
- **Control.** Start, stop and restart services, read the end of a log, open the folder or the page.
- **Metrics.** Shows one number per agent from a SQLite query or a command, with its trend.
- **Alerts.** Mac notifications and, if you want, Telegram messages with quiet hours and a daily summary.
- **Auto restart.** Up to three attempts per outage, only for services you mark.
- **Finds the cause.** If an agent depends on another one that is down, it says so. It also notices a metric that stopped moving.
- **History.** Uptime for 24 hours and 7 days, charts and a list of incidents.
- **Out of the way.** Lives in the menu bar, has a small always-on-top mode and a command palette (<kbd>⌘K</kbd>).

<table>
  <tr>
    <td width="50%"><img src="docs/images/agent.png" alt="Agent screen with uptime, actions and charts"></td>
    <td width="50%"><img src="docs/images/overview-light.png" alt="Overview in the light theme"></td>
  </tr>
  <tr>
    <td align="center">Agent screen</td>
    <td align="center">Light theme</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/palette.png" alt="Command palette with agents and commands"></td>
    <td align="center"><img src="docs/images/compact.png" width="230" alt="Compact mode: a small window with status and metrics"></td>
  </tr>
  <tr>
    <td align="center">Command palette</td>
    <td align="center">Compact mode, always on top</td>
  </tr>
</table>

The agents in all screenshots are invented.

## Install

You need a Mac with macOS 13 or newer.

### Download

1. Get the `.dmg` from [Releases](https://github.com/ugenyng/agent-hub/releases) and drag Agent Hub to Applications. The ready build is for Apple silicon.
2. Open it once. macOS will block it, because the app is not notarised by Apple.
3. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.

### Build it yourself

You need [Node.js](https://nodejs.org) 22.12 or newer, Git and about 600 MB of free space. If Git is missing, macOS offers to install it when you run the first command. An app you built yourself opens without the warning. Intel Macs should work too, but this has not been tested yet.

```bash
git clone https://github.com/ugenyng/agent-hub.git
cd agent-hub
npm ci
npx install-electron --no
npm run demo
```

The fourth command downloads Electron, about 120 MB, and prints nothing while it works. The last one opens the app with invented agents, so you can look around. Quit it with ⌘Q: only one copy runs at a time.

Then build the app and open it:

```bash
npm run pack
open "dist/Agent Hub.app"
```

To keep the app, drag it from `dist` to Applications.

## Add your agents

The first start shows a short welcome, then an empty list. There are three ways to fill it:

- **Find my launchd services** lists the jobs from `~/Library/LaunchAgents`. Pick the ones to watch.
- **Add an agent** opens a form.
- **Edit the file.** Everything is in one JSON file: `~/Library/Application Support/Agent Hub/registry.json`. Changes are picked up at the next check.

A small registry looks like this:

```json
{
  "groups": [
    {
      "title": "Research",
      "agents": [
        {
          "id": "news-scout",
          "name": "News Scout",
          "emoji": "🛰",
          "type": "service",
          "launchLabel": "com.example.news-scout",
          "port": 4100,
          "url": "http://localhost:4100",
          "log": "~/agents/news-scout/out.log",
          "metric": {
            "type": "sqlite",
            "db": "~/agents/news-scout/articles.db",
            "query": "SELECT count(*) || ' articles' FROM articles"
          }
        }
      ]
    }
  ]
}
```

Every field is described in [docs/registry.md](docs/registry.md). A larger sample is in [examples/registry.example.json](examples/registry.example.json).

## Security

The registry can contain commands, so **treat it like a script: do not use a registry from someone you do not trust.** Agent Hub adds these limits:

| What | How it is limited |
| --- | --- |
| Commands (`run`, `metric.cmd`) | Never run until you have seen the exact text and allowed it. If one character changes, Agent Hub asks again. After that they run with your user rights, without a sandbox. |
| SQLite metrics | Read-only, `SELECT` only, with SQLite's safe mode on. They need no approval. |
| Start, stop, restart | Only launchd user services by their label. Labels that start with `com.apple.` are refused. Job files are loaded only from `~/Library/LaunchAgents` and `/Library/LaunchAgents`. |
| Links | Only `http` and `https`. |
| The window | Has no access to Node.js, files or the network. It can ask the app only for a fixed list of actions. |

<p align="center"><img src="docs/images/permission.png" width="640" alt="Agent Hub shows the exact command and asks: Run Once, Always Allow or Cancel"></p>

**Auto restart** acts without asking. It is off unless you turn it on for a service.

**What leaves your Mac:** requests to the URLs in your registry and, if you turn it on, Telegram messages with agent names and their state. There is no analytics, no account and no update check.

**What is stored:** the registry, settings, history and approvals, in `~/Library/Application Support/Agent Hub`. The files can be read only by your user, but they are not encrypted. This includes the Telegram bot token and the optional `auth` field, so do not put important passwords there.

Found a security problem? See [SECURITY.md](SECURITY.md).

## Limitations

- macOS only. It relies on launchd.
- Not notarised, so the first start needs the extra step above.
- Controls user services, not system daemons that need `sudo`.
- Checks run while the app is open or in the menu bar. If you quit it, nothing is watched.
- No remote machines, except for checking a web address.
- No automatic updates.

## Development

| Command | What it does |
| --- | --- |
| `npm start` | Runs from source with your own registry |
| `npm test` | Unit tests |
| `npm run test:e2e` | Tests that drive the real window |
| `npm run pack` | Builds the app |
| `npm run smoke` | Checks a copy of the built app |
| `npm run dist` | Makes the `.dmg` and `.zip` |

Set `AGENT_HUB_DATA_DIR=/some/folder` to keep experiments away from your real data. There are no runtime dependencies, only Electron and a few build tools.

| Folder | What is there |
| --- | --- |
| `src/main` | Checks, launchd control, alerts, storage |
| `src/renderer` | The window: plain HTML, CSS and JavaScript |
| `scripts` | Icons, screenshots, banner, packaging |
| `test` | Unit and window tests |

## History

Agent Hub has been in development since July 2026. The public repository starts from a clean copy made in December 2026, so earlier commits are not here.

## License

[MIT](LICENSE) © 2026 [Yevhenii Zubov](https://lucianforseti.vercel.app). Icons and other third-party parts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
