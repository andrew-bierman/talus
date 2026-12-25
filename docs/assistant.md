# Local assistant (Ollama and Gemma 4)

Talus can answer questions about saved places, GPX tracks, and field notes with a Gemma 4 model running on the rig. It is off by default. When it is on, questions and trip data go only to an Ollama server on the same host.

## Turn it on

Install [Ollama](https://ollama.com) on the rig and download a model while you still have a connection:

```bash
ollama pull gemma4:e2b
TALUS_OLLAMA_URL=http://127.0.0.1:11434 ./talus serve
```

| Variable | Meaning |
| --- | --- |
| `TALUS_OLLAMA_URL` | Ollama base URL. Unset or blank keeps the assistant off. The host must be `localhost` or a loopback address. Any other host stops `talus serve` at startup. |
| `TALUS_OLLAMA_MODEL` | `gemma4:e2b` or `gemma4:e4b`. When unset, Talus uses the first one installed, in that order. |

The **Field & Rig** view shows the assistant only while `GET /api/capabilities` reports `assistant.available: true`.

## What keeps it offline

- The connection to Ollama ignores proxy settings, does not follow redirects, and refuses any address that is not loopback after name resolution.
- Models that Ollama marks as cloud-backed are not used.
- Talus never downloads a model. If neither model is installed, the capability reports `degraded` and names the `ollama pull` command to run.

Talus controls only its own connection. Ollama is a separate program that can reach the internet by itself. Start it with `OLLAMA_NO_CLOUD=1` to turn off its cloud features, and block its outbound traffic at the host if you need a guarantee for the whole rig. Talus also cannot tell when a loopback port is a tunnel to another machine.

## Ask a question

```bash
curl -s http://127.0.0.1:8090/api/assistant/ask \
  -H 'Content-Type: application/json' \
  -d '{"question": "Which campgrounds are near Leadville?", "topic": "places"}'
```

| `topic` | Local data used |
| --- | --- |
| `places` | Matches from the trip-pack search index. `packId` selects a sliced pack. |
| `gpx` | Distance, elevation, endpoints, and named waypoints computed from recent saved tracks. `trackId` selects one. |
| `notes` | Saved waypoint notes and field advisories. |

The response lists its `sources`. `grounded: false` means no local data matched and the model was not asked. `truncated: true` means some matching data did not fit, or the answer was cut at its length limit.

The endpoint returns `503` when the assistant is off, Ollama is stopped, the model is missing, the answer takes longer than three minutes, or another question is being answered. Maps, search, and routing keep working.

## Limits

- Answers can be wrong. Check them against the map, the cited sources, and the managing agency before travel.
- Place lookup matches words. It does not rank by distance, so "nearest" questions are unreliable.
- Anyone who can reach the Talus listener can ask questions, and answers can quote saved notes and tracks. The same viewers can already read that data through `/api/user/*`.
- In Compose, `127.0.0.1` is the Talus container, not the host. Run Ollama in the same network namespace (`network_mode: "service:library"`), or run the `talus` binary directly on the host.
