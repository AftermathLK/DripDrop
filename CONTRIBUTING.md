# Contributing to DripDrop

Please use fictional data in issues, screenshots and tests. Even a short water history can reveal when someone is home. Never attach a household export, a database, Supervisor credentials or a broker configuration.

## Development

From the repository root, use Node.js 24.13 or newer in the 24.x line.

```sh
cd dripdrop
npm ci --ignore-scripts
npm test
npm run demo
```

Open [localhost:8100](http://127.0.0.1:8100/). The demo uses UTC and an in-memory store, with no connection to Home Assistant or MQTT. Restart it to discard edits.

For a personal offline replay only, keep your file outside this checkout and use the exact sensor ID in that file.

```sh
node src/start.js --replay /path/to/history.csv sensor.water_flow_rate
node tools/validate.js /path/to/history.csv sensor.water_flow_rate
```

The validator samples alert transitions at one-minute intervals. Very brief alerts may fall between samples. Both commands inherit the local time zone. Set the TZ environment variable to the HA installation's IANA time zone if different.

## Screenshots

Run `npx playwright install chromium` then `npm run screenshots` from the App directory. To use an existing Edge installation set `DRIPDROP_BROWSER=msedge`. The script starts a private loopback server with synthetic fixtures and a fresh headless browser. It exercises the session editor, daily totals and context picker, checks the narrow layout, and exports the App Store artwork. The banner source is [docs/banner.svg](docs/banner.svg).

## Tests and review

- Keep raw changes and hourly means separate. Verify that any new segmentation logic conserves total measured volume.
- Test gaps, midnight boundaries and replay where relevant. Use a close synthetic approximation of a difficult signal.
- Run the checks before opening a pull request. Explain the expected result, the observed result and how to reproduce it.
- For a release, maintainers update the App and npm versions together, update the changelog and verify CI on main. HA uses the version in the App manifest to offer updates. A matching version tag such as `v1.2.3` triggers the release archive workflow.
