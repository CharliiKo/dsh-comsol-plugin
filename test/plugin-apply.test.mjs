import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply, inject, name } from '../lib/index.js';

function createMockCtx(cwd) {
	const registeredProviders = [];
	const registeredTools = [];
	return {
		registeredProviders,
		registeredTools,
		get(key) {
			if (key === 'workingDirectory') {
				return {
					ensure: async () => cwd,
				};
			}
			return undefined;
		},
		skills: {
			registerProvider(factory) {
				const p = factory({ signal: new AbortController().signal, invalidate() {} });
				registeredProviders.push(p);
				return () => {
					const idx = registeredProviders.indexOf(p);
					if (idx >= 0) registeredProviders.splice(idx, 1);
				};
			},
		},
		tools: {
			register(def) {
				registeredTools.push(def);
				return () => {
					const idx = registeredTools.indexOf(def);
					if (idx >= 0) registeredTools.splice(idx, 1);
				};
			},
		},
	};
}

test('plugin apply registers bundled comsol skill and 3 tools, and disposes cleanly', async () => {
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-comsol-plugin-'));
	try {
		const ctx = createMockCtx(tmp);
		const dispose = apply(ctx, { host: '127.0.0.1', port: 2036 });

		assert.equal(name, 'comsol');
		assert.deepEqual(inject, ['skills', 'tools']);
		assert.equal(ctx.registeredProviders.length, 1);
		assert.deepEqual(
			ctx.registeredTools.map((t) => t.name),
			['comsol_status', 'comsol_generate_model_card_java', 'comsol_run_java']
		);

		// Skill provider checks
		const candidates = await ctx.registeredProviders[0].list({});
		assert.equal(candidates.length, 1);
		assert.equal(candidates[0].name, 'comsol');
		assert.equal(candidates[0].source, 'bundled');
		assert.equal(candidates[0].rank, 600);
		assert.ok(fs.existsSync(candidates[0].resourceBase.path));

		const skillDef = await ctx.registeredProviders[0].get(candidates[0], {});
		assert.doesNotMatch(skillDef.content, /^---\n/);
		assert.match(skillDef.content, /comsol_status/);
		assert.match(skillDef.content, /comsol_run_java/);

		// Tool execution & rendering checks
		const statusTool = ctx.registeredTools.find((t) => t.name === 'comsol_status');
		const statusOut = await statusTool.execute({ comsolRoot: path.join(tmp, 'absent') }, {});
		assert.equal(statusOut.installation.found, false);
		assert.equal(statusOut.server.reachable, false);
		const renderedStatus = statusTool.output.render({}, statusOut);
		assert.match(renderedStatus[0].text, /COMSOL installation: NOT FOUND/);

		const genTool = ctx.registeredTools.find((t) => t.name === 'comsol_generate_model_card_java');
		const genOut = await genTool.execute({
			className: 'GenProbe',
			outputPath: 'src/GenProbe.java',
			card: {
				action: 'create',
				geometry: {
					component: 'comp1',
					tag: 'geom1',
					dimension: 2,
					finalize: 'union',
					parts: [{ tag: 'r1', size: ['10', '5'], pos: ['0', '0'] }],
				},
			},
		}, { agent: { id: 'a1' } });
		assert.equal(genOut.className, 'GenProbe');
		assert.ok(fs.existsSync(path.join(tmp, 'src', 'GenProbe.java')));
		const renderedGen = genTool.output.render({}, genOut);
		assert.match(renderedGen[0].text, /Generated COMSOL Java class: GenProbe/);

		// Presenters
		assert.equal(statusTool.presentCall({}).card, 'generic');
		const runTool = ctx.registeredTools.find((t) => t.name === 'comsol_run_java');
		assert.equal(runTool.presentCall({ className: 'Demo' }).card, 'terminal');
		assert.equal(runTool.presentResult({ className: 'Demo' }, { content: [{ type: 'text', text: 'ok' }], isError: false }).exitCode, 0);

		// Clean teardown
		dispose();
		assert.equal(ctx.registeredProviders.length, 0);
		assert.equal(ctx.registeredTools.length, 0);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

const ALLOWED_SCHEMA_KEYS = new Set([
	'type',
	'oneOf',
	'properties',
	'required',
	'additionalProperties',
	'items',
	'enum',
	'const',
	'description',
	'title',
	'default',
	'examples',
]);

function assertDshSchemaSubset(node, schemaPath) {
	assert.equal(typeof node, 'object', `${schemaPath} must be an object`);
	assert.notEqual(node, null, `${schemaPath} must not be null`);
	for (const key of Object.keys(node)) {
		assert.ok(ALLOWED_SCHEMA_KEYS.has(key), `${schemaPath}.${key} is outside DSH JSON Schema subset`);
	}
	if (node.properties) {
		for (const [k, v] of Object.entries(node.properties)) {
			assertDshSchemaSubset(v, `${schemaPath}.properties.${k}`);
		}
	}
	if (node.required) {
		assert.ok(Array.isArray(node.required), `${schemaPath}.required must be array`);
		for (const reqKey of node.required) {
			assert.ok(Object.hasOwn(node.properties ?? {}, reqKey), `${schemaPath}.required names missing property "${reqKey}"`);
		}
	}
	if (node.items) {
		assertDshSchemaSubset(node.items, `${schemaPath}.items`);
	}
	if (node.oneOf) {
		assert.ok(Array.isArray(node.oneOf) && node.oneOf.length >= 2, `${schemaPath}.oneOf must have >= 2 branches`);
		node.oneOf.forEach((branch, idx) => assertDshSchemaSubset(branch, `${schemaPath}.oneOf[${idx}]`));
	}
}

test('all registered tool parameters and output schemas obey DSH enforced JSON Schema subset', () => {
	const ctx = createMockCtx(process.cwd());
	const dispose = apply(ctx, {});
	try {
		for (const tool of ctx.registeredTools) {
			assert.equal(tool.parameters.type, 'object');
			assertDshSchemaSubset(tool.parameters, `${tool.name}.parameters`);
			assertDshSchemaSubset(tool.output.schema, `${tool.name}.output.schema`);
		}
	} finally {
		dispose();
	}
});

test('comsol_generate_model_card_java supports run=true end-to-end with mock COMSOL runtime', async () => {
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-comsol-e2e-'));
	try {
		const root = path.join(tmp, 'COMSOL62', 'Multiphysics');
		mkdirSync(path.join(root, 'bin', 'win64'), { recursive: true });
		mkdirSync(path.join(root, 'java', 'win64', 'jre', 'bin'), { recursive: true });
		mkdirSync(path.join(root, 'apiplugins'), { recursive: true });
		writeFileSync(path.join(root, 'apiplugins', 'dummy.jar'), '', 'utf8');

		const nodeExe = process.execPath;
		if (process.platform === 'win32') {
			const cScript = path.join(root, 'c.mjs');
			writeFileSync(cScript, `import fs from 'node:fs'; import path from 'node:path'; fs.writeFileSync(path.basename(process.argv[2], '.java') + '.class', 'OK');`, 'utf8');
			writeFileSync(path.join(root, 'bin', 'win64', 'comsolcompile.cmd'), `@echo off\r\n"${nodeExe}" "${cScript}" %*\r\n`, 'utf8');
			const jScript = path.join(root, 'j.mjs');
			writeFileSync(jScript, `import fs from 'node:fs'; const a = process.argv.slice(2); const i = a.indexOf('-classpath'); fs.writeFileSync(a[i+5], 'Done\\n'); console.log('GEOM_PROBLEMS 0'); console.log('SAVED ' + process.cwd() + '/m.mph');`, 'utf8');
			writeFileSync(path.join(root, 'java', 'win64', 'jre', 'bin', 'java.cmd'), `@echo off\r\n"${nodeExe}" "${jScript}" %*\r\n`, 'utf8');
		} else {
			mkdirSync(path.join(root, 'bin'), { recursive: true });
			writeFileSync(path.join(root, 'bin', 'comsol'), `#!/bin/sh\nshift\n"${nodeExe}" -e "const fs=require('fs'),p=require('path');fs.writeFileSync(p.basename(process.argv[1],'.java')+'.class','OK')" "$1"\n`, { mode: 0o755 });
			const jPath = process.platform === 'darwin'
				? path.join(root, 'java', process.arch === 'arm64' ? 'macarm64' : 'maci64', 'jre', 'Contents', 'Home', 'bin', 'java')
				: path.join(root, 'java', process.arch === 'arm64' ? 'glnxarm64' : 'glnxa64', 'jre', 'bin', 'java');
			mkdirSync(path.dirname(jPath), { recursive: true });
			writeFileSync(jPath, `#!/bin/sh\n"${nodeExe}" -e "const fs=require('fs');const a=process.argv.slice(1);const i=a.indexOf('-classpath');fs.writeFileSync(a[i+5],'Done\\n');console.log('GEOM_PROBLEMS 0');" "$@"\n`, { mode: 0o755 });
		}

		const workDir = path.join(tmp, 'work');
		mkdirSync(workDir, { recursive: true });
		const ctx = createMockCtx(workDir);
		const dispose = apply(ctx, { comsolRoot: root });
		try {
			const genTool = ctx.registeredTools.find((t) => t.name === 'comsol_generate_model_card_java');
			const out = await genTool.execute({
				className: 'RunCardTest',
				outputPath: 'java/RunCardTest.java',
				run: true,
				card: {
					action: 'create',
					save: 'out/m.mph',
					geometry: {
						component: 'comp1',
						tag: 'geom1',
						dimension: 2,
						finalize: 'union',
						parts: [{ tag: 'r1', size: ['10', '2'], pos: ['0', '0'] }],
					},
				},
			}, { agent: { id: 'a1' } });
			assert.equal(out.runResult.ok, true);
			assert.equal(out.runResult.markers.geomProblems, 0);
			const text = genTool.output.render({}, out)[0].text;
			assert.match(text, /COMSOL Java RunCardTest: SUCCESS/);
		} finally {
			dispose();
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
