<p align="center">
  <img src="dripdrop/logo.png" width="100%" alt="DripDrop — Water intelligence for Home Assistant">
</p>

<p align="center">
  <a href="https://github.com/AftermathLK/DripDrop/actions/workflows/checks.yml"><img alt="Build and test status" src="https://github.com/AftermathLK/DripDrop/actions/workflows/checks.yml/badge.svg"></a>
  <a href="dripdrop/DOCS.md"><img alt="Home Assistant OS App" src="https://img.shields.io/badge/Home_Assistant_OS-App-18BCF2?logo=homeassistant&amp;logoColor=white"></a>
  <img alt="MQTT Discovery" src="https://img.shields.io/badge/MQTT-Discovery-6351A2?logo=mqtt&amp;logoColor=white">
  <img alt="SQLite local storage" src="https://img.shields.io/badge/SQLite-local_storage-167a8a?logo=sqlite&amp;logoColor=white">
</p>

**Was that a long shower, a load of laundry, or a toilet that keeps refilling?** DripDrop turns a whole-home flow sensor into a timeline you can read. Open a draw in Home Assistant, see where the gallons went, and teach DripDrop the names of the fixtures you recognize.

DripDrop keeps the original flow changes in a local database, learns from your labels, and publishes usage and alert entities through MQTT. It runs alongside Home Assistant Core. No DripDrop account, cloud inference service, or separate dashboard server is required.

<p align="center">
  <a href="https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FAftermathLK%2FDripDrop"><img src="https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg" alt="Add DripDrop to the Home Assistant App store"></a>
</p>

<p align="center">
  <a href="#install">Install</a> &nbsp; · &nbsp;
  <a href="#try-the-demo">Try the demo</a> &nbsp; · &nbsp;
  <a href="dripdrop/DOCS.md">Full guide</a> &nbsp; · &nbsp;
  <a href="dripdrop/CHANGELOG.md">Changelog</a> &nbsp; · &nbsp;
  <a href="https://github.com/AftermathLK/DripDrop/issues">Issues</a>
</p>

![DripDrop session editor showing an eight-minute shower. A highlighted rise in flow marks a possible toilet refill.](docs/session.png)

*The amber section is a second possible draw during a shower. Of the 17.747 gallons measured, DripDrop estimates that 1.81 gallons went to the toilet. The total stays the same. All screenshots use fictional data from the included demo.*

## Install

You'll need **Home Assistant OS** on amd64 or aarch64, an instantaneous flow sensor reporting **US gal/min** or **GPM**, and a Supervisor-registered MQTT broker such as the Mosquitto App. Enable [MQTT Discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery) with the default prefix. Keep Recorder enabled for the flow sensor to import available history.

1. [Add the repository](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FAftermathLK%2FDripDrop). You can also open **Settings → Apps → Install app → ⋮ → Repositories** and paste `https://github.com/AftermathLK/DripDrop`.
2. Choose **DripDrop → Install**. If needed, select **Check for updates**. The first install builds the container on your HA host and requires internet access.
3. On the App's **Configuration** tab, replace `sensor.water_flow_rate` with your rate sensor's entity ID. A Droplet flow-rate entity is one example. Save before starting.
4. Start DripDrop, enable **Show in sidebar**, then open the Web UI. Run a tap for a few seconds, turn it off and open the completed session. Give it a name you'll recognize next time.

**Updates** appear through the HA App store when the repository version changes. Keep the same repository URL. Local and repository installations have separate storage. [Read the setup and backup guide](dripdrop/DOCS.md) before moving an existing installation.

> **Early release.** DripDrop estimates which fixtures ran. Verify its readings against your meter and keep independent leak protection in place. The App sends monitoring data to HA and has no valve controls.

## What a single meter can tell you

### Ten short fills, one load of laundry

A washing machine may open its valve for a few seconds, wait a minute, then repeat. DripDrop looks for groups of similar pulses and leaves the dry intervals visible. A power sensor can help distinguish a wash cycle from someone using a tap repeatedly.

<table>
<tr>
<td width="56%" valign="top"><img src="docs/cycle.png" alt="Ten short water pulses grouped as a 4.223-gallon wash cycle, with the washer power changing from 8 to 186"></td>
<td valign="top">

**Teach it what happened**

- Label a whole cycle with a fixture name.
- Split a session at a point on the graph or merge adjacent draws.
- Mark maintenance and ignored examples to keep them out of training.
- Review the states of selected HA entities at the start and up to 90 seconds later.

In this demo, the washer power reading rises from **8 to 186** while water arrives in ten separate fills. DripDrop can use both signals the next time it sees a similar pattern.

</td>
</tr>
</table>

### A tap in the kitchen or a tap upstairs?

Choose up to 32 optional context entities in the panel. Motion, lights, humidity, appliance power and presence can help distinguish otherwise similar draws. DripDrop compares new sessions with examples you label, including changes in these signals. Start with a few clear examples per fixture. Ambiguous matches can remain **Unclassified**.

<table>
<tr>
<td width="47%" valign="top"><img src="docs/context.png" alt="Context picker with bathroom, appliance and occupancy entities. An empty home is configured as the away state."></td>
<td valign="top">
<img src="docs/breakdown.png" alt="Daily water use split between shower, garden hose, washing machine, toilet and kitchen tap">

**See where the water went.** Select Today or This week for a fixture breakdown. Totals follow the Home Assistant time zone and split draws at local midnight. Reclassifying a session changes the allocation while preserving the original meter reading.

</td>
</tr>
</table>

## Alerts you can use in automations

DripDrop publishes **14 MQTT entities** under one device. Use individual alerts to route notifications, or watch `binary_sensor.dripdrop_alert` for an overall warning. Its attributes include the active reasons and supporting measurements.

| Signal | What to look for |
| --- | --- |
| **High flow** | At least 5 GPM for 30 seconds by default |
| **Continuous flow** | One uninterrupted draw lasting 45 minutes by default |
| **Flow while away** | Flow overlaps your configured away state for two minutes by default |
| **Repeated refills** | Four similar small fills with a recurring interval, a possible flapper problem |
| **No quiet window** | A fully observed day without five continuous minutes at zero |
| **Unusual hourly use** | Current or preceding hour exceeds the local, season-aware historical threshold |
| **Regeneration overrun** | A recognized overnight treatment cycle or its backwash runs too long |

A normal softener cycle can look like a slow leak. DripDrop checks the time, the slow draw, the late backwash and evidence of earlier cycles. A matching pattern gets a limited exemption from selected rules. Sustained high flow and overruns are still monitored. The [detection guide](dripdrop/DOCS.md#how-alerts-are-tuned) gives the exact assumptions so you can compare them with your equipment.

For dashboard cards, start with `sensor.dripdrop_active_fixture`, `sensor.dripdrop_confidence`, `sensor.dripdrop_last_session`, `sensor.dripdrop_today` and `sensor.dripdrop_week`. The usage sensors expose per-fixture totals in their `fixtures` attribute. [See every entity and default threshold](dripdrop/DOCS.md#home-assistant-outputs).

## How the data stays useful

- **Every recorded change counts.** If a meter reports 2 GPM and then reports zero 45 seconds later, the estimated draw is 1.5 gallons. DripDrop holds the reported value until the next change. Unknown and unavailable states break the draw.
- **History has two jobs.** Available raw changes become replayable sessions. Older hourly means inform the baseline. Hourly averages cannot reconstruct a shower or a wash cycle.
- **Your corrections persist.** SQLite stores raw changes, session boundaries, fixture labels and selected context in the App's private data directory. Physical flow checks continue even if you split or ignore a session.
- **You control the inputs.** Context capture begins when you select an entity. The App uses Home Assistant's privileged Core API proxy and administrator Ingress. It publishes fixture names, totals and alert details to the local broker. Protect broker access and include the App in backups.
- **The sensor still matters.** A source integration may rely on its vendor's cloud. A meter silently holding a stale value can look like a real steady draw. Keep sensor availability monitoring enabled.

## Try the demo

Use Node.js 24.13 or newer in the 24.x series. The demo runs entirely on your computer with an in-memory database. It needs neither Home Assistant nor a broker.

```sh
git clone https://github.com/AftermathLK/DripDrop.git
cd DripDrop/dripdrop
npm ci --ignore-scripts
npm run demo
```

Open [localhost:8100](http://127.0.0.1:8100/). Select **Washing machine**, expand the context panel, then try splitting the cycle. Restarting restores the fictional household.

## Help improve DripDrop

Have a fixture that behaves differently? [Open an issue](https://github.com/AftermathLK/DripDrop/issues) with a short **synthetic** sequence and what you expected DripDrop to do. Please leave household exports, location information, real entity IDs and credentials out of public reports.

[Development and testing](CONTRIBUTING.md) · [Installation and troubleshooting](dripdrop/DOCS.md) · [Changelog](dripdrop/CHANGELOG.md)

---

<p align="center">
  Built by <a href="https://github.com/AftermathLK">AftermathLK</a> for the Home Assistant community.<br>
  If DripDrop helped you track down a mystery draw, <a href="https://ko-fi.com/AftermathLK"><strong>buy me a coffee on Ko-fi</strong></a>.
</p>
