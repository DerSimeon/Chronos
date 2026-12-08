# Chronos Velocity plugin

Reports the proxy's player count and every registered backend (address, reachable, player names) to the Chronos panel every few seconds. The panel shows them on the Minecraft page. Runs on Velocity 3.4+ and 4.x (Java 21+).

## Install

1. In Chronos, create a service account (Access > Service accounts) and give it a token with only the `mc:report` scope.
2. Download `chronos-velocity-<version>.jar` from the GitHub release and put it in the proxy's `plugins/` folder (Velocity stack: `volumes/server/plugins/`).
3. Start the proxy once. It writes `plugins/chronos/config.properties`. Fill in:
   ```properties
   url=https://chronos.example.com
   token=chr_...
   interval-seconds=5
   ```
4. Restart the proxy. The log shows `Reporting to ...`.

Users need `mc:read` to see the Minecraft page (admins have it).

## Build

```sh
./gradlew build   # build/libs/chronos-velocity-dev.jar
```
