# live

A public sandbox for devices made with Hardcraft's browser IDE: a device sends its readings, and visitors watch them on
a page, each shown with its modules' own widgets. A few devices are always on in our home office; the rest are what
visitors make. Later, instruments of a lab network join the same page.

Part of [Hardcraft](https://hardcraft.ai), beside its [browser IDE](https://hardcraft.ai/ide/).

This is a proof of concept: the API below is what devices use, and it grows as real needs show.

## How a device gets here

1. **A key.** `POST /api/devices` with `{ "name": "Desk light", "board": "Raspberry Pi Pico W", "modules": ["si1151"] }`
   gives `{ id, key, page }`. The key is shown once. Modules are drivers of
   [ModuleCraft](https://github.com/hardcraft-ai/modulecraft) modules that have a `[host]` section (`GET /api/modules`).
2. **Readings.** `POST /api/devices/<id>/readings` with `Authorization: Bearer <key>` and the driver's JSON reply,
   for example `{ "si1151": { "lux": 312.4, "white": 4711, "ir": 1234, "gain": 5, "hsig": 0, "over": false } }`.
   The module's enricher turns it into what the widget shows, with the device's settings.
3. **Settings.** `PUT /api/devices/<id>/settings/<driver>` with the key: the enricher's settings (a calibration).
4. **Gone.** A device quiet for 7 days leaves the list and its key expires; `DELETE /api/devices/<id>` with the key
   takes it away at once.

**Over MQTT.** A device on Wi-Fi can send the same readings to `mqtts://live.hardcraft.ai:8883` (TLS, with SNI; no user
name or password), topic `live/<id>/readings`, with its key inside the JSON:

```json
{ "key": "<the key>", "si1151": { "lux": 312.4, "white": 4711, "ir": 1234, "gain": 5, "hsig": 0, "over": false } }
```

Anyone may publish there, but only the service reads, so the key is seen by no one else. A refused message gets no answer
(MQTT has no reply), so try the key with the HTTP API first. The same rate applies.

From a browser, the API answers any origin: the [craftcore IDE](https://github.com/hardcraft-ai/craftcore) has a
**Send to live** button that makes a device and sends the readings of the board on its serial port.

## Reading

| | |
| --- | --- |
| `GET /api/devices` | devices sending now, with their latest readings |
| `GET /api/devices/<id>` | one device, its latest readings and settings |
| `GET /api/devices/<id>/readings?from=&to=&step=` | readings of a time range (ms); with `step`, averages per step |
| `GET /api/devices/<id>/live` | server-sent events: each reading as it comes |
| `GET /api/live` | server-sent events of every device, with `device` in each message |
| `GET /api/modules` | the modules the sandbox shows, with their widget and enricher |

## Limits

One reading a second per device (bursts of ten), 4 kB a reading, three new devices a day from one address, 500 devices
at once. Readings are kept 30 days. Names and descriptions are shown as plain text. Widgets and enrichers come only
from the modules the service is given: nothing a visitor sends runs as code; enrichers run in a separate context with
a time limit.

## Running it

```sh
LIVE_MODULES=/path/to/modulecraft/modules LIVE_ADMIN_TOKEN=… npm start     # http://127.0.0.1:8790
npm test
```

Node.js 22.5 or later, no dependencies (SQLite is Node's own). `LIVE_DB` (default `data/live.db`), `LIVE_PORT`,
`LIVE_HOST`, `LIVE_TRUST_PROXY=1` behind a proxy that sets `X-Real-IP`. `POST /api/admin/devices/<id>` with the admin
token and `{ "showcase": true }` keeps a device listed first and its key from expiring; `{ "hidden": true }` hides it.

## Licence

Apache-2.0 (see `LICENSE` and `NOTICE`).
