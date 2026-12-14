# Installing DripDrop

DripDrop runs alongside Home Assistant on HA OS (amd64 or aarch64). It reads a flow-rate sensor in US gallons per minute. A Hydrific Droplet exposed in HA is one example. It needs no separate vendor login. The source sensor still depends on whichever integration supplies it.

## Install from the App store

1. [Add the DripDrop repository](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FAftermathLK%2FDripDrop) in Home Assistant. To do it manually, open **Settings → Apps → Install app → ⋮ → Repositories**, enter **https://github.com/AftermathLK/DripDrop** and select **Add**. Keep that URL for updates. See [Home Assistant App repositories](https://contributors.home-assistant.io/apps/guides/repository/).
2. Choose **DripDrop → Install**. If it is missing, select **Check for updates**. The initial build needs access to the Node image, Alpine packages and npm. Runtime processing stays local.
3. Before starting, open the App's **Configuration** tab. Replace the example **Flow sensor** value with the exact ID of your rate sensor and save. Enable **Start on boot**, **Watchdog** and **Show in sidebar**. Start the App, then **Open Web UI**. The [Supervisor Core proxy](https://contributors.home-assistant.io/apps/guides/communication/), [Ingress](https://contributors.home-assistant.io/apps/guides/ingress/) and Supervisor MQTT service supply the connections. No token belongs in the options.
4. Confirm **Connected**, a current flow value and an increasing count of hourly observations. Recorder must include the flow entity. The first run requests ten days of raw history and up to two years of hourly means. Subsequent connections replay missing raw changes within the configured retention window. Statistics refresh hourly. A recent HA purge can leave some dates with only hourly data.
5. If you have older exported data, open **Settings → Import older history** in DripDrop and choose the original HA `history.csv`. Import the newest file first. Import is optional and only adds raw readings earlier than the first stored tick. Recent live data wins. Hourly means are upserted. The file must have the columns `entity_id,state,last_changed` in that order, a chronological hourly prefix followed by raw changes, and end at zero or a gap. Maximum 16 MiB. It is processed locally.
6. Under **Settings → Devices & services → MQTT** look for the **DripDrop** device. The broker must be registered with Supervisor and [MQTT Discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery) enabled with the default discovery prefix. If the broker is offline, collection continues and the App retries. The App assumes a single DripDrop instance per broker.

## Configuration

| Option | Default | When to change it |
| --- | --- | --- |
| `entity` | `sensor.water_flow_rate` | **Set this first.** Choose an instantaneous rate reporting `gal/min` or `gpm`. A cumulative volume sensor cannot provide the waveform. |
| `history_days` | 10 | Match Recorder's raw retention (1–31 days). A longer request cannot recover purged changes. |
| `continuous_minutes` | 45 | Allow a longer normal irrigation or bath fill (5–240 minutes). |
| `high_gpm` | 5 | Select a sustained high rate for the property (0.1–100 GPM). |
| `away_minutes` | 2 | Set how long flow must overlap the configured away state (1–60 minutes). |
| `hour_floor_gal` | 28 | Set the minimum daytime threshold for unusual hourly consumption (1–500 gallons). |

## Verify before relying on alerts

- Run a tap briefly. Confirm the live fixture changes from Idle to Unclassified or a prediction. Close it and wait for the sensor to report zero. Compare the final volume and waveform to HA history.
- Open a completed session and save a known fixture name. Restart **DripDrop** and check that the label survived and the last draw was not duplicated. Check the sidebar for coverage and MQTT availability.
- Monitor the new entities alongside your current warnings. A quiet alert state only describes the observations DripDrop received. A sensor that silently stops publishing while its HA state remains valid cannot be distinguished from a genuine hold by state changes alone. Keep independent leak alarms and sensor health checks enabled.

## Teach fixtures

Click any recent session. The chart shows the actual held rate in GPM over elapsed time. Select a point to inspect the flow or split at that time. A split in a dry interval snaps to the following pulse. **Merge** combines the selected session with the next chronological session. Boundaries cannot cross missing data. Changing boundaries clears the affected labels and keeps the original ticks.

Start with two or three confidently identified examples per fixture, including whole appliance cycles. Use consistent names. Clear the fixture field and save to remove a training example. **Ignore** and **Maintenance** exclude examples from learning and show separate usage buckets. All measured gallons still count. User edits never disable physical flow rules.

Amber bands indicate possible extra draws over a steady background. Assign an optional second fixture to each. Their estimated extra gallons are subtracted from the base allocation. Unassigned extras appear as **Possible overlap**. The base label trains on the adjusted features. Extra labels allocate the residual for that session only. Equal-flow sources and changing faucet settings can look identical to one meter.

Under **Settings**, choose up to 32 entities by name or ID. For example, add a bathroom light, humidity sensor or smart plug. Set one as the away indicator and supply the exact state that means away, such as `0` for `zone.home` or `not_home` for an appropriate household tracker. Away detection is off until configured. Capture starts when selected. Opening the context panel shows the state at the start, state up to 90 seconds later, numeric differences and transient changes. Context inside an App outage may be unknown. No past presence data is invented.

Click **Today** or **This week** to inspect fixture totals. Calendar boundaries follow HA local time and weeks start Monday. Totals include the active hold and are limited to recorded raw coverage. Label changes can reclassify earlier usage.

## Home Assistant outputs

These are the requested default IDs. HA can disambiguate names if an ID is already in use. Use the actual entities on the MQTT device when configuring notifications in the automation editor.

| Entity | State and attributes |
| --- | --- |
| `sensor.dripdrop_active_fixture` | Idle, Unclassified or fixture name, plus start time, gallons, peak GPM and pulse count |
| `sensor.dripdrop_confidence` | Similarity score from 0 to 100 percent. This is a heuristic score, not a calibrated probability |
| `sensor.dripdrop_last_session` | Latest completed fixture and details including end, duration, overlap count and interruption flag |
| `sensor.dripdrop_today`, `sensor.dripdrop_week` | Gallons with a `fixtures` attribute mapping names to gallons |
| `binary_sensor.dripdrop_alert` | Any rule active, with `reasons` and rule-specific `details` |
| `binary_sensor.dripdrop_high` | Sustained rate at or above `high_gpm` (5 by default) for 30 seconds |
| `binary_sensor.dripdrop_continuous` | No zero for `continuous_minutes` (45 by default) during a single uninterrupted draw |
| `binary_sensor.dripdrop_away` | Flow and away state overlap for `away_minutes` (2 by default) |
| `binary_sensor.dripdrop_refills` | Four similar small fills in three hours, spaced at least three minutes apart with similar intervals |
| `binary_sensor.dripdrop_no_zero` | No continuous five-minute zero within a fully observed rolling day |
| `binary_sensor.dripdrop_unusual` | Current or preceding clock hour exceeds the learned limit, with observed gallons, comparison sample and threshold |
| `binary_sensor.dripdrop_regeneration` | Expected regeneration, with phase and recurrence evidence |
| `binary_sensor.dripdrop_overrun` | Probable regeneration still running after 125 minutes or over nine minutes of backwash |

For actionable notifications, use the individual binary sensors. The aggregate may stay on when a second rule starts. The App does not send messages itself. Entities become unavailable when flow is unknown or the Core feed or App goes offline. MQTT last will covers an unexpected App disconnect. If the broker itself is down, HA's MQTT connection also matters.

## How alerts are tuned

Hourly means become baseline gallons by multiplying by 60. The historical sample matches local hour and calendar month ±1 month across up to two years. With fewer than 21 seasonal observations, all months for the matching hour are considered. At least 14 samples are required. The limit is the largest of 1.45 times the 95th percentile, median plus 10 gallons and `hour_floor_gal` (28 by default, capped at 12 from midnight to 5 AM). These are review thresholds. A large shower or several ordinary draws can cross them.

Regeneration candidates begin between 1 and 4 AM local time. The detector looks for a priming flow around 0.3–0.5 GPM, an extended slow phase around 0.13–0.245 GPM and a late backwash, including a peak around 5.3 GPM. A previous measured cycle or a plausible three-hour LTS pattern 4.5–8.5 days earlier adds evidence. Without priming or recurrence a low-only candidate gets at most 12 minutes of grace until a backwash is recognized. A matching cycle pauses continuous and away warnings and is discounted from hourly comparisons. Sustained high flow, missed quiet periods and overruns remain independent. A different overnight draw can resemble this profile. Validate the next real cycle.

## Storage and recovery

The SQLite database lives at `/data/dripdrop.sqlite` in the App's private persistent storage. Include the App in HA backups and monitor disk space. There is no automatic expiry. Stop the App before copying a SQLite database manually, or use a consistent SQLite backup including any active WAL. Keep a backup before uninstalling, as removal can delete the App data. Stopping the App leaves the retained MQTT discovery records offline. To retire the device, stop the App and remove its MQTT discovery records and device in HA.

The Core proxy grants broad access. The App only reads HA states, history, configuration and statistics. No host ports are published. Access to the panel is restricted to admins. Selected entity states and fixture names can be sensitive. Removing a context entity stops future collection and excludes it from predictions, while its older records remain in the private database. Broker subscribers with access to DripDrop topics can see fixture names, totals and alert details. Raw ticks and selected context states stay in the App.

## Updates and troubleshooting

Use **Settings → Apps** to install offered updates. DripDrop keeps its private database through ordinary updates of the same App. Back up the App first. A local installation and a repository installation are separate Apps with separate storage. Do not run both on the same broker. There is no automatic transfer of labels between them.

| Symptom | Check |
| --- | --- |
| Reconnecting, HTTP 404 | Verify that the entity ID exists and the state is visible in Home Assistant. Check the App log. |
| Expected flow in gal/min | Use a sensor whose reported unit is US gallons per minute. Changing the unit text without converting values produces incorrect totals. |
| No hourly observations | Check that Recorder includes the sensor and that HA has mean statistics for it. Statistics are optional for fixture learning. |
| MQTT offline | Check the Supervisor MQTT service and the MQTT integration, then enable discovery with the default prefix. |
| Database belongs to another flow entity | Restore the original entity ID. Each database is bound to its first stored source to avoid combining meters. |
| No fixtures yet | Label a few complete sessions. Similar examples with conflicting labels can produce an Unclassified result. |
| Gaps in daily usage | Check the raw coverage indicator and Recorder retention. Hourly summaries cannot reconstruct individual sessions. |

For help, [open an issue](https://github.com/AftermathLK/DripDrop/issues). Use a small synthetic example. Remove personal readings, IDs, credentials and location information from diagnostics before sharing.
