# @local/dsh-comsol

DeepSeek Harness (DSH) Host bundle adapted from [2p1c/comsol-skills](https://github.com/2p1c/comsol-skills) using the **Enhanced Bundle** architecture (Skill Provider + Cross-Platform Native Tools + Config + Agent Preset).

## Features

- **Bundled `comsol` Skill**: Registers `assets/comsol/SKILL.md`, `model-card.md`, and `examples/layer-stack.md` on `ctx.skills` (`source: "bundled"`).
- **Cross-Platform Java Runner (`comsol_run_java`)**: Replaces the Unix-only `run-java.sh` with a Node.js runner supporting **Windows** (`comsolcompile.exe` / `jre\bin\java.exe`), **macOS**, and **Linux**. Automatically captures `compile.log`, `stdout.log`, `progress.log`, and parses `MODEL_TAG`, `GEOM_PROBLEMS`, `SAVED`, and `IMAGE` markers.
- **Model Card Java Generator (`comsol_generate_model_card_java`)**: Validates model cards and generates deterministic, package-free Java source following `model-card.md` rules (with `hmax <= 0.8 * thinnest_layer` checks).
- **Diagnostics (`comsol_status`)**: Auto-detects `COMSOL_ROOT` and probes `mphserver` TCP reachability (`host:port`).
- **Optional Agent Preset (`COMSOL Simulation`)**: Declared in `cordis.patch.yml` via `@deepseek-ai/dsh-agent-preset`.

## Configuration (`cordis.patch.yml` or Environment Variables)

| Option | Env Fallback | Default | Description |
| --- | --- | --- | --- |
| `host` | `COMSOL_HOST` | `localhost` | Running `mphserver` hostname |
| `port` | `COMSOL_PORT` | `2036` | Running `mphserver` port |
| `user` | `COMSOL_USER` | — | Optional login username |
| `password` | `COMSOL_PASSWORD` | — | Optional login password |
| `comsolRoot` | `COMSOL_ROOT` | auto-detect | COMSOL Multiphysics installation root |
| `runsDir` | `COMSOL_API_RUNS` | `comsol-api-runs` | Directory for run artifacts & logs |
| `timeoutMs` | — | `300000` | Compile/run timeout in milliseconds |

## Unit Tests

```bash
node --test test/*.test.mjs
```

## Manual Installation into DSH (Not Run Automatically)

In DSH Web UI: **Plugins → Add plugin** → select the local `dsh-comsol-plugin` directory.
