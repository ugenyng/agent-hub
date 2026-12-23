# The registry file

Agent Hub reads its list of agents from one file:

```
~/Library/Application Support/Agent Hub/registry.json
```

Open it from the menu **File → Show Registry File**. You can edit it by hand or in the app. Before every change made in the app, the old version is saved to `registry-backups` (the last ten are kept).

If the file is broken, Agent Hub says what is wrong and does not touch it. A wrong field is ignored with a warning, the rest of the agent still works.

## Structure

```json
{ "groups": [ { "title": "Research", "agents": [ { "id": "news-scout", "name": "News Scout" } ] } ] }
```

Paths may start with `~/`.

## Fields

| Field | Example | Meaning |
| --- | --- | --- |
| `id` | `"news-scout"` | **Required.** Unique. Latin letters, digits, `.`, `_`, `-`. |
| `name` | `"News Scout"` | **Required.** |
| `type` | `"service"` | `service`, `web`, `script`, `app` or `extension`. Without it: `script`. |
| `emoji`, `subtitle`, `notes` | `"🛰"` | Shown in the window. |
| `launchLabel` | `"com.example.news-scout"` | launchd label. Needed for status and buttons of a service. |
| `plist` | `"~/Library/LaunchAgents/scout.plist"` | Only if the file is not named `<launchLabel>.plist`. |
| `port` | `4100` | Local port that must be listening. |
| `url` | `"http://localhost:4100"` | Page to open. For `web` it is also checked. |
| `allowSelfSigned` | `true` | Accept a self-signed certificate when checking `url`. |
| `folder` | `"~/agents/news-scout"` | Folder to open. |
| `log` | `"~/agents/news-scout/out.log"` | Log to show. For scheduled jobs its change time is the last run. |
| `run` | `"cd ~/agents && ./build.sh"` | Command for the button **Run in Terminal**. Asks before it runs. |
| `schedule` | `"periodic"` | The job runs from time to time and is healthy between runs. |
| `expectHours` | `26` | A scheduled job is late after this many hours. Without it: 26. |
| `autoheal` | `true` | Restart the service when it goes down. Up to three attempts, at least a minute apart. |
| `dependsOn` | `["vector-store"]` | Ids of agents this one needs. |
| `metric` | see below | A number to show. |
| `metricStallHours` | `6` | Report the metric if it does not change for this long. |
| `auth` | `"user / password"` | A login to copy. **Saved as plain text**, so only for unimportant local logins. |

## Status

| Status | Meaning |
| --- | --- |
| Running, Online | The process runs and the port listens, or the page answers. A page that asks for a login counts as online. |
| Sleeping | A scheduled job that finished without an error. |
| Ready | The script, app or folder is in place. |
| Degraded | The process runs but the port is silent, or a scheduled job failed or is late. |
| Stopped, Down, Missing | Not running, not answering, or the folder is gone. |

## Metrics

The text is shown as it is. The first number in it is used for the chart.

**From SQLite.** The database is opened read-only. The query must start with `SELECT` or `WITH`.

```json
"metric": { "type": "sqlite", "db": "~/agents/news.db", "query": "SELECT count(*) || ' articles' FROM articles" }
```

**From a command.** The first line of its output is used. It runs in the background at every check and must finish in five seconds. Agent Hub asks you once for every new or changed command.

```json
"metric": { "type": "cmd", "cmd": "ls ~/inbox | wc -l" }
```

## Telegram alerts

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Send your bot any message, so that it may write to you.
3. In **Settings** enter the token and your numeric chat ID, then press **Send a test**.
