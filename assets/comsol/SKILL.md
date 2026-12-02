---
name: comsol
description: >
  Compiles and runs package-free Java against an already running COMSOL
  Multiphysics server, using the bundled comsol compile command and the
  apiplugins classpath. Use when inspecting or modifying a live COMSOL model,
  setting parameters, running a study, building geometry from a model card, or
  when the user mentions mphserver, the COMSOL Java API, comsol-api, or 建模.
compatibility: >
  Requires COMSOL Multiphysics 6.2 or newer and an mphserver already listening
  on the same computer. Cross-platform via @local/dsh-comsol tools on Windows,
  macOS, and Linux. No Python package and no extra Java libraries.
metadata:
  version: "2.0.0"
  comsol_version: "6.2"
---

# COMSOL API client

Inspect and modify the model that already lives on a COMSOL Multiphysics server. One interaction is one Java file: connect, read the model tag, change the model, disconnect.

Do not start a second COMSOL process. Do not call `ModelUtil.initStandalone`. Do not add Java packages or extra libraries.

## DSH Native Tools (Preferred)

When `@local/dsh-comsol` is active, prefer these built-in tools over shell scripts (especially on Windows, where `scripts/run-java.sh` is unsupported):

1. `comsol_status`: Check detected `COMSOL_ROOT`, compiler (`comsolcompile.exe` / `comsol`), bundled JRE, `apiplugins`, and TCP reachability of `mphserver` (`host:port`).
2. `comsol_generate_model_card_java`: Validate a structured Model Card and generate (optionally save/run) deterministic, package-free COMSOL Java code following [model-card.md](model-card.md).
3. `comsol_run_java`: Compile and execute a package-free Java file (or inline `code` + `className`) against the running `mphserver`, capturing `compile.log`, `stdout.log`, `progress.log`, and parsed markers (`MODEL_TAG`, `GEOM_PROBLEMS`, `SAVED`, `IMAGE`) in `comsol-api-runs/`.

## Server

The server is already running. Same computer, any COMSOL license:

```bash
comsol mphserver -port 2036 -multi on
```

The first launch asks for a username, a password, and a confirmation. COMSOL stores that login. A later launch can add `-login never` and will not ask again. `-multi on` keeps the server up after disconnect. `-login never` with no stored login exits with `Cannot find login information`.

Default connection is `localhost:2036`. Override via plugin configuration or `COMSOL_HOST`, `COMSOL_PORT`, `COMSOL_USER`, `COMSOL_PASSWORD`, and `COMSOL_ROOT`.

## Run (Manual / Legacy Fallback)

On macOS/Linux, `scripts/run-java.sh` sits next to this file. In DSH, prefer `comsol_run_java`, which works on Windows, macOS, and Linux and produces the same `comsol-api-runs/<timestamp>-<ClassName>/` artifacts:

- `<ClassName>.java` — the source that was run
- `compile.log` — `comsol compile` / `comsolcompile` output
- `stdout.log` — the Java program's stdout and stderr
- `progress.log` — COMSOL progress (computation time, memory, degrees of freedom) from `ModelUtil.showProgress`

Read `stdout.log` and `progress.log` before the next interaction. Do not edit a previous run directory.

## Java file

Default package. File name equals the public class name. `main` receives `host`, `port`, absolute progress-log path, then optional `user` and `password`. `comsol_run_java` supplies those arguments automatically.

Call sequence:

1. `ModelUtil.connect`
2. `ModelUtil.showProgress(progressPath)`
3. Print every entry of `ModelUtil.tags()` as `MODEL_TAG <tag>`. If the list is empty, print `NO_MODEL` and exit 2, unless this interaction's task is to create or load a model.
4. Change the model only after the tag has been printed.
5. `ModelUtil.disconnect()` then `System.exit`, both inside `finally`. A server-side exception leaves non-daemon threads running and the client hangs if the process is allowed to return normally.

```java
import com.comsol.model.*;
import com.comsol.model.util.*;

public class SetParameter {
  public static void main(String[] args) {
    String host = args[0];
    int port = Integer.parseInt(args[1]);
    String progressPath = args[2];
    int exitCode = 0;
    try {
      if (args.length >= 5) {
        ModelUtil.connect(host, port, args[3], args[4]);
      } else {
        ModelUtil.connect(host, port);
      }
      ModelUtil.showProgress(progressPath);
      String[] tags = ModelUtil.tags();
      if (tags.length == 0) {
        System.out.println("NO_MODEL");
        exitCode = 2;
        return;
      }
      String tag = tags[0];
      Model model = ModelUtil.model(tag);
      System.out.println("MODEL_TAG " + tag);
      model.param().set("agent_probe", "42");
      String value = model.param().get("agent_probe");
      System.out.println("PARAM agent_probe=" + value);
    } finally {
      try {
        ModelUtil.disconnect();
      } catch (Throwable ignored) {}
      System.exit(exitCode);
    }
  }
}
```

Before editing a node, print its feature tags (`model.component().tags()`, then the physics or geometry tags). Use tags copied from the model. Do not invent them.

## Build from a model card

When the user asks to create or change geometry, read [model-card.md](model-card.md) and follow it. Build only the fields the card contains. Do not invent a missing number, tag, physics interface, or material node.

A filled card is [examples/layer-stack.md](examples/layer-stack.md). New cards copy that shape. If the user has not provided a card, write one in that shape from the documents they named, show it, and build only after the numbers are on the card. Use `comsol_generate_model_card_java` to validate the card and generate deterministic Java code.
