# Changelog

## 1.0.1

First public repository build.

- Set the flow sensor in App configuration and follow the Home Assistant time zone.
- Store raw flow history and sessions in SQLite, separate from Recorder retention.
- Review, split, merge and label draws. Inspect possible overlaps and appliance cycles.
- Learn from selected context entities and publish fixture, usage and alert data through MQTT Discovery.
- Try the interface using a self-contained synthetic demo.
- Verify the App with synthetic regression tests, local HA and MQTT test servers and a container smoke test in CI.
