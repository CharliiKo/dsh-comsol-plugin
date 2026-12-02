import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveConfig } from '../lib/config.js';
import {
	checkComsolServer,
	detectComsolInstallation,
	parseStdoutMarkers,
	resolvePlatformSpec,
	runComsolJava,
	truncateLog,
	validateJavaSource,
} from '../lib/comsol-runtime.js';

function createFakeComsolInstall(baseDir, { platform = process.platform, arch = process.arch, behavior = 'ok' } = {}) {
	const spec = resolvePlatformSpec(platform, arch);
	const root = path.join(baseDir, 'COMSOL62', 'Multiphysics');
	const apipluginsDir = path.join(root, 'apiplugins');
	const nativeLibDir = path.join(root, spec.nativeLibRelPath);
	mkdirSync(apipluginsDir, { recursive: true });
	mkdirSync(nativeLibDir, { recursive: true });
	writeFileSync(path.join(apipluginsDir, 'dummy.jar'), '', 'utf8');

	const javaDest = path.join(root, spec.javaRelPaths[0]);
	mkdirSync(path.dirname(javaDest), { recursive: true });

	const compilerCandidate = platform === 'win32'
		? spec.compilerCandidates.find((c) => c.relPath.endsWith('.cmd'))
		: spec.compilerCandidates[0];
	const compilerDest = path.join(root, compilerCandidate.relPath);
	mkdirSync(path.dirname(compilerDest), { recursive: true });

	if (platform === 'win32') {
		// Fake compiler.cmd using Node from PATH/process.execPath
		const nodeExe = process.execPath;
		const compileScript = path.join(root, 'mock-compile.mjs');
		writeFileSync(
			compileScript,
			`import fs from 'node:fs';
import path from 'node:path';
const src = process.argv[2];
if (${JSON.stringify(behavior)} === 'compile-fail') {
  console.error('error: ";" expected');
  process.exit(1);
}
const cls = path.basename(src, '.java') + '.class';
fs.writeFileSync(cls, 'CAFEBABE', 'utf8');
console.log('Compiled ' + src);
`,
			'utf8'
		);
		writeFileSync(compilerDest, `@echo off\r\n"${nodeExe}" "${compileScript}" %*\r\n`, 'utf8');

		// Fake java launcher: since javaDest is .exe path in spec, we instead create java.cmd OR use a compiled/node shim?
		// Wait: on Windows `spawn` cannot run a non-PE `.exe` text file; if we point java to a `.cmd` OR test real Node shim via PATH?
		// Wait: let's check! If `javaDest` is `java.exe`, Windows won't execute a text script named `.exe`.
		// So for testing subprocess execution on Windows, we can copy `process.execPath`? No, node.exe expects a JS file as argv[1], while java receives `-Djava.awt.headless=true`!
		// Instead, let's check how `detectComsolInstallation` picks `java`:
		// What if `resolvePlatformSpec` checks `java.cmd` only if we add it? No, real COMSOL only has `java.exe`.
		// Wait: on Windows, `execProcess` runs `install.java` — in unit tests on Windows we can create a tiny valid native stub OR check if `behavior` runs via a small C#/PowerShell/batch? Wait: `comsolcompile.cmd` IS supported, or even simpler: in `runComsolJava`, allow optional `detectInstallation` / `_execProcess` injection OR compile a tiny 3-line C# `.exe`? No, even cleaner: allow optional `execImpl` or `installOverride`? Wait — better yet, let's test BOTH:
		// 1. Real subprocess execution using `installOverride` / or `comsol.cmd`? Actually on Windows `execPath` is `node.exe`; if `installOverride` is NOT used, we'd want real `comsol-runtime` tested! Wait: on Windows we DO have `gcc`/`csc`? No, don't assume a C# compiler. What about allowing an optional `javaRelPaths` fallback `java.cmd` ONLY or `_runProcess`? No, keeping production `resolvePlatformSpec` clean and adding `java.cmd` as last fallback in `javaRelPaths` is actually harmless AND lets batch/cmd wrappers work if needed, OR wait: does COMSOL ever ship `java.cmd`? No. Wait: what if `runComsolJava` accepts an optional `install` or `detectComsol`? Still, testing `execProcess` with real child processes (`node.exe` via `.cmd` wrapper) IS super valuable!
		// Wait: if `javaRelPaths` checks `java.exe`, `java`, AND on `win32` `java.cmd` as last fallback? No real COMSOL has `java.cmd`, so it never hurts production, and allows clean cross-platform testing with real child processes! Let's check: is there any downside to `java.cmd` as the LAST fallback in `win32` `javaRelPaths`? None!
		writeFileSync(
			path.join(root, 'mock-java.mjs'),
			`import fs from 'node:fs';
const args = process.argv.slice(2);
const cpIdx = args.indexOf('-classpath');
const mainClass = args[cpIdx + 2];
const host = args[cpIdx + 3];
const port = args[cpIdx + 4];
const progressPath = args[cpIdx + 5];
const user = args[cpIdx + 6] || '';
const pass = args[cpIdx + 7] || '';
fs.writeFileSync(progressPath, 'Progress: 100% DOF=128\\n', 'utf8');
console.log('ARGS=' + JSON.stringify({ mainClass, host, port, user, pass }));
if (${JSON.stringify(behavior)} === 'no-model') {
  console.log('NO_MODEL');
  process.exit(2);
}
console.log('MODEL_TAG Model1');
console.log('GEOM_PROBLEMS 0');
console.log('SAVED C:/tmp/out.mph');
console.log('IMAGE C:/tmp/out.png');
`,
			'utf8'
		);
		const javaCmd = path.join(path.dirname(javaDest), 'java.cmd');
		writeFileSync(javaCmd, `@echo off\r\n"${nodeExe}" "${path.join(root, 'mock-java.mjs')}" %*\r\n`, 'utf8');
	} else {
		const nodeExe = process.execPath;
		writeFileSync(
			compilerDest,
			`#!/bin/sh\nif [ "$1" = "compile" ]; then shift; fi\nif [ "${behavior}" = "compile-fail" ]; then echo "compile error" >&2; exit 1; fi\n"${nodeExe}" -e "const fs=require('fs'),p=require('path');fs.writeFileSync(p.basename(process.argv[1],'.java')+'.class','CAFEBABE')" "$1"\n`,
			{ mode: 0o755 }
		);
		writeFileSync(
			javaDest,
			`#!/bin/sh\n"${nodeExe}" -e "const fs=require('fs');const a=process.argv.slice(1);const i=a.indexOf('-classpath');fs.writeFileSync(a[i+5],'Progress: 100%\\n');console.log('MODEL_TAG Model1');console.log('GEOM_PROBLEMS 0');" "$@"\n`,
			{ mode: 0o755 }
		);
	}

	return root;
}

test('resolveConfig merges explicit config, env vars, and defaults', () => {
	const def = resolveConfig({}, {});
	assert.deepEqual(def, {
		host: 'localhost',
		port: 2036,
		user: undefined,
		password: undefined,
		comsolRoot: undefined,
		runsDir: 'comsol-api-runs',
		timeoutMs: 300_000,
		tcpTimeoutMs: 2_500,
	});

	const fromEnv = resolveConfig({}, {
		COMSOL_HOST: '127.0.0.1',
		COMSOL_PORT: '2040',
		COMSOL_USER: 'alice',
		COMSOL_PASSWORD: 'secret',
		COMSOL_ROOT: 'C:\\COMSOL62',
		COMSOL_API_RUNS: 'custom-runs',
	});
	assert.equal(fromEnv.host, '127.0.0.1');
	assert.equal(fromEnv.port, 2040);
	assert.equal(fromEnv.user, 'alice');
	assert.equal(fromEnv.password, 'secret');
	assert.equal(fromEnv.comsolRoot, 'C:\\COMSOL62');
	assert.equal(fromEnv.runsDir, 'custom-runs');

	const override = resolveConfig({ host: 'sim.local', port: 3000, timeoutMs: 12000 }, { COMSOL_PORT: '2040' });
	assert.equal(override.host, 'sim.local');
	assert.equal(override.port, 3000);
	assert.equal(override.timeoutMs, 12000);
});

test('detectComsolInstallation supports Windows, macOS, and Linux layouts', () => {
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-comsol-detect-'));
	try {
		// Simulated macOS arm64 layout
		const macRoot = path.join(tmp, 'mac', 'COMSOL62', 'Multiphysics');
		mkdirSync(path.join(macRoot, 'bin'), { recursive: true });
		mkdirSync(path.join(macRoot, 'java', 'macarm64', 'jre', 'Contents', 'Home', 'bin'), { recursive: true });
		mkdirSync(path.join(macRoot, 'apiplugins'), { recursive: true });
		writeFileSync(path.join(macRoot, 'bin', 'comsol'), '');
		writeFileSync(path.join(macRoot, 'java', 'macarm64', 'jre', 'Contents', 'Home', 'bin', 'java'), '');

		const mac = detectComsolInstallation({ comsolRoot: macRoot, platform: 'darwin', arch: 'arm64' });
		assert.equal(mac.found, true);
		assert.equal(mac.arch, 'macarm64');
		assert.deepEqual(mac.compilerArgsPrefix, ['compile']);

		// Simulated Linux x64 layout
		const linRoot = path.join(tmp, 'lin', 'comsol62', 'multiphysics');
		mkdirSync(path.join(linRoot, 'bin'), { recursive: true });
		mkdirSync(path.join(linRoot, 'java', 'glnxa64', 'jre', 'bin'), { recursive: true });
		mkdirSync(path.join(linRoot, 'apiplugins'), { recursive: true });
		writeFileSync(path.join(linRoot, 'bin', 'comsol'), '');
		writeFileSync(path.join(linRoot, 'java', 'glnxa64', 'jre', 'bin', 'java'), '');

		const lin = detectComsolInstallation({ comsolRoot: linRoot, platform: 'linux', arch: 'x64' });
		assert.equal(lin.found, true);
		assert.equal(lin.arch, 'glnxa64');

		// Simulated Windows win64 layout with comsolcompile.exe
		const winRoot = path.join(tmp, 'win', 'COMSOL62', 'Multiphysics');
		mkdirSync(path.join(winRoot, 'bin', 'win64'), { recursive: true });
		mkdirSync(path.join(winRoot, 'java', 'win64', 'jre', 'bin'), { recursive: true });
		mkdirSync(path.join(winRoot, 'apiplugins'), { recursive: true });
		writeFileSync(path.join(winRoot, 'bin', 'win64', 'comsolcompile.exe'), '');
		writeFileSync(path.join(winRoot, 'java', 'win64', 'jre', 'bin', 'java.exe'), '');

		const win = detectComsolInstallation({ comsolRoot: winRoot, platform: 'win32', arch: 'x64' });
		assert.equal(win.found, true);
		assert.equal(win.arch, 'win64');
		assert.deepEqual(win.compilerArgsPrefix, []);

		// Missing root reports clear issues
		const missing = detectComsolInstallation({ comsolRoot: path.join(tmp, 'nope'), platform: 'win32', arch: 'x64' });
		assert.equal(missing.found, false);
		assert.ok(missing.issues.length > 0);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test('validateJavaSource enforces package-free and matching public class rules', () => {
	const ok = validateJavaSource({
		code: 'import com.comsol.model.*;\npublic class Probe {\n  public static void main(String[] a) {}\n}\n',
		className: 'Probe',
	});
	assert.equal(ok.className, 'Probe');

	assert.throws(
		() => validateJavaSource({ code: 'package foo;\npublic class Probe {}', className: 'Probe' }),
		/package declarations are not allowed/
	);
	assert.throws(
		() => validateJavaSource({ code: 'public class Other {}', className: 'Probe' }),
		/public class Probe not found/
	);
	assert.throws(
		() => validateJavaSource({ code: 'public class Bad {}', className: '123Bad' }),
		/valid Java identifier/
	);
});

test('parseStdoutMarkers and truncateLog extract markers and bound long logs', () => {
	const parsed = parseStdoutMarkers([
		'MODEL_TAG Model1',
		'MODEL_TAG Model2',
		'PARAM agent_probe=42',
		'GEOM_PROBLEMS 0',
		'SAVED E:\\work\\model.mph',
		'IMAGE E:\\work\\plot.png',
	].join('\n'));
	assert.deepEqual(parsed.modelTags, ['Model1', 'Model2']);
	assert.equal(parsed.geomProblems, 0);
	assert.equal(parsed.params.agent_probe, '42');
	assert.deepEqual(parsed.savedPaths, ['E:\\work\\model.mph']);
	assert.deepEqual(parsed.imagePaths, ['E:\\work\\plot.png']);

	const truncated = truncateLog('x'.repeat(200), 50);
	assert.match(truncated, /150 chars omitted/);
	assert.ok(truncated.endsWith('x'.repeat(50)));
});

test('checkComsolServer probes open and closed TCP ports accurately', async () => {
	const server = net.createServer();
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();

	try {
		const up = await checkComsolServer({ host: '127.0.0.1', port, timeoutMs: 1000 });
		assert.equal(up.reachable, true);
		assert.equal(up.port, port);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}

	const down = await checkComsolServer({ host: '127.0.0.1', port, timeoutMs: 500 });
	assert.equal(down.reachable, false);
});

test('runComsolJava compiles, runs, records artifacts, and handles failures', async () => {
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-comsol-run-'));
	try {
		const comsolRoot = createFakeComsolInstall(tmp, { behavior: 'ok' });
		const cwd = path.join(tmp, 'workspace');
		mkdirSync(cwd, { recursive: true });

		const res = await runComsolJava({
			cwd,
			className: 'ProbeModel',
			code: 'import com.comsol.model.*;\npublic class ProbeModel {\n  public static void main(String[] args) {}\n}\n',
			host: '127.0.0.1',
			port: 2036,
			user: 'u1',
			password: 'p1',
			comsolRoot,
		});

		assert.equal(res.ok, true);
		assert.equal(res.stage, 'run');
		assert.equal(res.exitCode, 0);
		assert.ok(fs.existsSync(res.javaPath));
		assert.ok(fs.existsSync(res.compileLogPath));
		assert.ok(fs.existsSync(res.stdoutLogPath));
		assert.ok(fs.existsSync(res.progressLogPath));
		assert.deepEqual(res.markers.modelTags, ['Model1']);
		assert.equal(res.markers.geomProblems, 0);
		assert.deepEqual(res.markers.savedPaths, ['C:/tmp/out.mph']);
		assert.deepEqual(res.markers.imagePaths, ['C:/tmp/out.png']);
		assert.match(res.stdout, /"user":"u1"/);
		assert.match(res.progress, /Progress: 100%/);

		// Compile failure case
		const failCompileRoot = createFakeComsolInstall(path.join(tmp, 'c2'), { behavior: 'compile-fail' });
		const failCompile = await runComsolJava({
			cwd,
			className: 'ProbeModel',
			code: 'public class ProbeModel {}',
			comsolRoot: failCompileRoot,
		});
		assert.equal(failCompile.ok, false);
		assert.equal(failCompile.stage, 'compile');
		assert.equal(failCompile.exitCode, 1);

		// NO_MODEL runtime exit 2 case
		const noModelRoot = createFakeComsolInstall(path.join(tmp, 'c3'), { behavior: 'no-model' });
		const noModel = await runComsolJava({
			cwd,
			className: 'ProbeModel',
			code: 'public class ProbeModel {}',
			comsolRoot: noModelRoot,
		});
		assert.equal(noModel.ok, false);
		assert.equal(noModel.stage, 'run');
		assert.equal(noModel.exitCode, 2);
		assert.equal(noModel.markers.noModel, true);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
