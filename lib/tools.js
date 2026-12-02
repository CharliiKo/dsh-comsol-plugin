import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	checkComsolServer,
	detectComsolInstallation,
	runComsolJava,
} from './comsol-runtime.js';
import { generateModelCardJava } from './model-card.js';

async function resolveCwd(ctx, exec) {
	const wd = ctx?.get?.('workingDirectory');
	if (wd && exec?.agent) {
		try {
			return await wd.ensure(exec.agent, exec.signal);
		} catch {
			// Fall back to process.cwd() in tests or detached contexts.
		}
	}
	return process.cwd();
}

function renderStatus(value) {
	const { installation, server } = value;
	const lines = [
		`COMSOL installation: ${installation.found ? 'READY' : 'NOT FOUND'} (${installation.platform}/${installation.arch})`,
		`  comsolRoot: ${installation.comsolRoot ?? '(none)'}`,
		`  compiler:   ${installation.compiler ?? '(missing)'}`,
		`  java:       ${installation.java ?? '(missing)'}`,
		`  apiplugins: ${installation.apipluginsDir ?? '(missing)'}`,
	];
	if (installation.issues.length > 0) {
		lines.push(`  issues:     ${installation.issues.join('; ')}`);
	}
	lines.push(
		`mphserver (${server.host}:${server.port}): ${server.reachable ? `REACHABLE (${server.latencyMs} ms)` : `UNREACHABLE (${server.error ?? 'closed'})`}`
	);
	return [{ type: 'text', text: lines.join('\n') }];
}

function renderRunResult(value) {
	const status = value.ok
		? 'SUCCESS'
		: value.timedOut
			? 'TIMED OUT'
			: value.aborted
				? 'ABORTED'
				: `FAILED (${value.stage}, exit=${value.exitCode})`;

	const lines = [
		`COMSOL Java ${value.className}: ${status}`,
		`Server: ${value.server} | COMSOL: ${value.comsolRoot}`,
		`Run dir: ${value.runDir}`,
		`Logs: compile=${value.compileLogPath}, stdout=${value.stdoutLogPath}, progress=${value.progressLogPath}`,
	];

	const m = value.markers ?? {};
	if (m.modelTags?.length) lines.push(`MODEL_TAG: ${m.modelTags.join(', ')}`);
	if (m.noModel) lines.push('NO_MODEL: true');
	if (m.modelExists) lines.push(`MODEL_EXISTS: ${m.modelExists}`);
	if (m.geomProblems !== null && m.geomProblems !== undefined) lines.push(`GEOM_PROBLEMS: ${m.geomProblems}`);
	if (m.savedPaths?.length) lines.push(`SAVED: ${m.savedPaths.join(', ')}`);
	if (m.imagePaths?.length) lines.push(`IMAGE: ${m.imagePaths.join(', ')}`);

	if (value.stage === 'compile' && value.compileLog) {
		lines.push('--- compile.log ---', value.compileLog.trim());
	}
	if (value.stdout) {
		lines.push('--- stdout.log ---', value.stdout.trim());
	}
	if (value.progress) {
		lines.push('--- progress.log ---', value.progress.trim());
	}

	return [{ type: 'text', text: lines.join('\n') }];
}

function renderModelCardResult(value) {
	const lines = [
		`Generated COMSOL Java class: ${value.className} (action=${value.action})`,
	];
	if (value.outputPath) lines.push(`Written to: ${value.outputPath}`);
	if (value.warnings?.length) {
		lines.push(`Warnings:\n- ${value.warnings.join('\n- ')}`);
	}
	if (value.runResult) {
		lines.push('', ...renderRunResult(value.runResult).map((b) => b.text));
	} else {
		lines.push('--- Java Source ---', value.code.trimEnd());
	}
	return [{ type: 'text', text: lines.join('\n') }];
}

const RUN_RESULT_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: [
		'ok',
		'stage',
		'exitCode',
		'className',
		'runDir',
		'compileLogPath',
		'stdoutLogPath',
		'progressLogPath',
		'markers',
	],
	properties: {
		ok: { type: 'boolean' },
		stage: { type: 'string', enum: ['compile', 'run'] },
		exitCode: { type: 'integer' },
		timedOut: { type: 'boolean' },
		aborted: { type: 'boolean' },
		className: { type: 'string' },
		runDir: { type: 'string' },
		javaPath: { type: 'string' },
		compileLogPath: { type: 'string' },
		stdoutLogPath: { type: 'string' },
		progressLogPath: { type: 'string' },
		compileLog: { type: 'string' },
		stdout: { type: 'string' },
		progress: { type: 'string' },
		comsolRoot: { type: 'string' },
		server: { type: 'string' },
		markers: {
			type: 'object',
			additionalProperties: false,
			properties: {
				modelTags: { type: 'array', items: { type: 'string' } },
				noModel: { type: 'boolean' },
				modelExists: { oneOf: [{ type: 'string' }, { type: 'null' }] },
				geomProblems: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
				savedPaths: { type: 'array', items: { type: 'string' } },
				imagePaths: { type: 'array', items: { type: 'string' } },
			},
		},
	},
};

function formatRunOutput(res) {
	return {
		ok: res.ok,
		stage: res.stage,
		exitCode: res.exitCode,
		timedOut: res.timedOut,
		aborted: res.aborted,
		className: res.className,
		runDir: res.runDir,
		javaPath: res.javaPath,
		compileLogPath: res.compileLogPath,
		stdoutLogPath: res.stdoutLogPath,
		progressLogPath: res.progressLogPath,
		compileLog: res.compileLog,
		stdout: res.stdout,
		progress: res.progress,
		comsolRoot: res.comsolRoot,
		server: res.server,
		markers: {
			modelTags: res.markers.modelTags,
			noModel: res.markers.noModel,
			modelExists: res.markers.modelExists,
			geomProblems: res.markers.geomProblems,
			savedPaths: res.markers.savedPaths,
			imagePaths: res.markers.imagePaths,
		},
	};
}

export function createComsolTools(ctx, resolvedConfig) {
	const comsolStatusTool = {
		name: 'comsol_status',
		description:
			'Check the local COMSOL Multiphysics installation (COMSOL_ROOT, compiler, bundled JRE, apiplugins) and test TCP connectivity to the running mphserver.',
		parameters: {
			type: 'object',
			additionalProperties: false,
			properties: {
				host: {
					type: 'string',
					description: 'Override mphserver hostname (defaults to plugin config / COMSOL_HOST / localhost).',
				},
				port: {
					type: 'integer',
					description: 'Override mphserver port (defaults to plugin config / COMSOL_PORT / 2036).',
				},
				comsolRoot: {
					type: 'string',
					description: 'Override COMSOL installation root directory (COMSOL_ROOT).',
				},
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				required: ['installation', 'server'],
				properties: {
					installation: {
						type: 'object',
						additionalProperties: false,
						required: ['found', 'platform', 'arch', 'issues'],
						properties: {
							found: { type: 'boolean' },
							platform: { type: 'string' },
							arch: { type: 'string' },
							comsolRoot: { oneOf: [{ type: 'string' }, { type: 'null' }] },
							compiler: { oneOf: [{ type: 'string' }, { type: 'null' }] },
							java: { oneOf: [{ type: 'string' }, { type: 'null' }] },
							apipluginsDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
							nativeLibDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
							issues: { type: 'array', items: { type: 'string' } },
						},
					},
					server: {
						type: 'object',
						additionalProperties: false,
						required: ['reachable', 'host', 'port', 'latencyMs'],
						properties: {
							reachable: { type: 'boolean' },
							host: { type: 'string' },
							port: { type: 'integer' },
							latencyMs: { type: 'integer' },
							error: { type: 'string' },
						},
					},
				},
			},
			render: (_args, value) => renderStatus(value),
		},
		timeoutMs: 15_000,
		isConcurrencySafe: () => true,
		presentCall: (args) => ({
			card: 'generic',
			kind: 'read',
			title: `Check COMSOL server (${args?.host ?? resolvedConfig.host}:${args?.port ?? resolvedConfig.port})`,
		}),
		async execute(args = {}) {
			const host = typeof args.host === 'string' && args.host.trim() ? args.host.trim() : resolvedConfig.host;
			const port = Number.isInteger(args.port) && args.port >= 1 && args.port <= 65535 ? args.port : resolvedConfig.port;
			const comsolRoot = typeof args.comsolRoot === 'string' && args.comsolRoot.trim()
				? args.comsolRoot.trim()
				: resolvedConfig.comsolRoot;

			const installation = detectComsolInstallation({ comsolRoot });
			const server = await checkComsolServer({
				host,
				port,
				timeoutMs: resolvedConfig.tcpTimeoutMs,
			});

			return {
				installation: {
					found: installation.found,
					platform: installation.platform,
					arch: installation.arch,
					comsolRoot: installation.comsolRoot,
					compiler: installation.compiler,
					java: installation.java,
					apipluginsDir: installation.apipluginsDir,
					nativeLibDir: installation.nativeLibDir,
					issues: installation.issues,
				},
				server,
			};
		},
	};

	const comsolRunJavaTool = {
		name: 'comsol_run_java',
		description:
			'Compile and run a package-free COMSOL Java interaction cross-platform (Windows, macOS, Linux) against an already running mphserver, saving source and logs into comsol-api-runs/.',
		parameters: {
			type: 'object',
			additionalProperties: false,
			properties: {
				filePath: {
					type: 'string',
					description: 'Path to an existing .java file (relative to workspace or absolute). Omit when supplying inline code.',
				},
				code: {
					type: 'string',
					description: 'Inline package-free Java source code. Requires className when filePath is omitted.',
				},
				className: {
					type: 'string',
					description: 'Public Java class name (defaults to basename of filePath).',
				},
				host: {
					type: 'string',
					description: 'Override mphserver hostname.',
				},
				port: {
					type: 'integer',
					description: 'Override mphserver port.',
				},
				runsDir: {
					type: 'string',
					description: 'Override comsol-api-runs output root.',
				},
				comsolRoot: {
					type: 'string',
					description: 'Override COMSOL_ROOT directory.',
				},
				timeoutMs: {
					type: 'integer',
					description: 'Execution timeout in milliseconds (default 300000).',
				},
			},
		},
		output: {
			schema: RUN_RESULT_SCHEMA,
			render: (_args, value) => renderRunResult(value),
		},
		timeoutMs: Math.max(resolvedConfig.timeoutMs, 60_000),
		isConcurrencySafe: () => false,
		presentCall: (args) => ({
			card: 'terminal',
			title: `Run COMSOL Java (${args?.className || args?.filePath || 'inline'})`,
			description: `Target ${args?.host ?? resolvedConfig.host}:${args?.port ?? resolvedConfig.port}`,
		}),
		presentResult: (args, result) => ({
			card: 'terminal',
			title: `COMSOL Java (${args?.className || args?.filePath || 'run'})`,
			output: result?.content?.[0]?.type === 'text' ? result.content[0].text : undefined,
			exitCode: result?.isError ? 1 : 0,
		}),
		async execute(args = {}, exec) {
			const cwd = await resolveCwd(ctx, exec);
			const res = await runComsolJava({
				cwd,
				filePath: args.filePath,
				code: args.code,
				className: args.className,
				host: args.host ?? resolvedConfig.host,
				port: args.port ?? resolvedConfig.port,
				user: resolvedConfig.user,
				password: resolvedConfig.password,
				runsDir: args.runsDir ?? resolvedConfig.runsDir,
				comsolRoot: args.comsolRoot ?? resolvedConfig.comsolRoot,
				timeoutMs: args.timeoutMs ?? resolvedConfig.timeoutMs,
				signal: exec?.signal,
			});

			return formatRunOutput(res);
		},
	};

	const comsolGenerateModelCardTool = {
		name: 'comsol_generate_model_card_java',
		description:
			'Validate a COMSOL model card specification (parameters, 2D/3D geometry stack or parts, mesh, surface plot export) and generate deterministic package-free Java source following model-card.md. Optionally write to a .java file and execute immediately.',
		parameters: {
			type: 'object',
			additionalProperties: false,
			required: ['card'],
			properties: {
				card: {
					type: 'object',
					additionalProperties: true,
					description: 'Structured model card object matching skills/comsol/model-card.md.',
				},
				className: {
					type: 'string',
					description: 'Public Java class name (default BuildFromModelCard).',
				},
				outputPath: {
					type: 'string',
					description: 'Optional workspace-relative or absolute path to write the generated .java file.',
				},
				run: {
					type: 'boolean',
					description: 'If true, compile and execute the generated Java against mphserver immediately.',
				},
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				required: ['className', 'action', 'code', 'warnings'],
				properties: {
					className: { type: 'string' },
					action: { type: 'string', enum: ['create', 'update'] },
					code: { type: 'string' },
					outputPath: { type: 'string' },
					warnings: { type: 'array', items: { type: 'string' } },
					runResult: RUN_RESULT_SCHEMA,
				},
			},
			render: (_args, value) => renderModelCardResult(value),
		},
		timeoutMs: Math.max(resolvedConfig.timeoutMs, 60_000),
		isConcurrencySafe: (args) => !args?.run && !args?.outputPath,
		presentCall: (args) => ({
			card: 'generic',
			kind: args?.run ? 'execute' : 'other',
			title: `Generate COMSOL model card Java (${args?.className ?? 'BuildFromModelCard'})`,
		}),
		async execute(args = {}, exec) {
			const cwd = await resolveCwd(ctx, exec);
			const generated = generateModelCardJava(args.card, {
				className: args.className,
				cwd,
			});

			let resolvedOutputPath;
			if (typeof args.outputPath === 'string' && args.outputPath.trim() !== '') {
				const target = path.isAbsolute(args.outputPath)
					? path.normalize(args.outputPath)
					: path.resolve(cwd, args.outputPath);
				await mkdir(path.dirname(target), { recursive: true });
				await writeFile(target, generated.code, 'utf8');
				resolvedOutputPath = target;
			}

			let runResult;
			if (args.run === true) {
				const rawRun = await runComsolJava({
					cwd,
					filePath: resolvedOutputPath,
					code: generated.code,
					className: generated.className,
					host: resolvedConfig.host,
					port: resolvedConfig.port,
					user: resolvedConfig.user,
					password: resolvedConfig.password,
					runsDir: resolvedConfig.runsDir,
					comsolRoot: resolvedConfig.comsolRoot,
					timeoutMs: resolvedConfig.timeoutMs,
					signal: exec?.signal,
				});
				runResult = formatRunOutput(rawRun);
			}

			return {
				className: generated.className,
				action: generated.card.action,
				code: generated.code,
				...(resolvedOutputPath ? { outputPath: resolvedOutputPath } : {}),
				warnings: generated.warnings,
				...(runResult ? { runResult } : {}),
			};
		},
	};

	return [comsolStatusTool, comsolGenerateModelCardTool, comsolRunJavaTool];
}

export { renderStatus, renderRunResult, renderModelCardResult };
