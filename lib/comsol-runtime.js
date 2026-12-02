import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const JAVA_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_RETURNED_LOG_CHARS = 16_000;

export function truncateLog(text, maxChars = MAX_RETURNED_LOG_CHARS) {
	const raw = String(text ?? '');
	if (raw.length <= maxChars) return raw;
	const omitted = raw.length - maxChars;
	return `... [${omitted} chars omitted; read the log file for full output]\n` + raw.slice(-maxChars);
}

/**
 * Resolve COMSOL architecture name and relative binary layout for a target OS/CPU.
 */
export function resolvePlatformSpec(platform = process.platform, arch = process.arch, homeDir = os.homedir()) {
	if (platform === 'win32') {
		return {
			platform: 'win32',
			arch: 'win64',
			javaRelPaths: [
				path.join('java', 'win64', 'jre', 'bin', 'java.exe'),
				path.join('java', 'win64', 'jre', 'bin', 'java'),
				path.join('java', 'win64', 'jre', 'bin', 'java.cmd'),
			],
			compilerCandidates: [
				{ relPath: path.join('bin', 'win64', 'comsolcompile.exe'), argsPrefix: [] },
				{ relPath: path.join('bin', 'comsolcompile.exe'), argsPrefix: [] },
				{ relPath: path.join('bin', 'win64', 'comsolcompile.cmd'), argsPrefix: [] },
				{ relPath: path.join('bin', 'comsolcompile.cmd'), argsPrefix: [] },
				{ relPath: path.join('bin', 'comsol.exe'), argsPrefix: ['compile'] },
				{ relPath: path.join('bin', 'win64', 'comsol.exe'), argsPrefix: ['compile'] },
			],
			nativeLibRelPath: path.join('lib', 'win64'),
			searchParents: [
				'C:\\Program Files\\COMSOL',
				'D:\\Program Files\\COMSOL',
				'C:\\COMSOL',
				'D:\\COMSOL',
			],
		};
	}

	if (platform === 'darwin') {
		const comsolArch = arch === 'arm64' ? 'macarm64' : arch === 'x64' ? 'maci64' : null;
		if (!comsolArch) {
			throw new Error(`Unsupported macOS architecture for COMSOL: ${arch}`);
		}
		return {
			platform: 'darwin',
			arch: comsolArch,
			javaRelPaths: [path.join('java', comsolArch, 'jre', 'Contents', 'Home', 'bin', 'java')],
			compilerCandidates: [{ relPath: path.join('bin', 'comsol'), argsPrefix: ['compile'] }],
			nativeLibRelPath: path.join('lib', comsolArch),
			searchParents: ['/Applications'],
		};
	}

	if (platform === 'linux') {
		const comsolArch = arch === 'x64' ? 'glnxa64' : (arch === 'arm64' || arch === 'aarch64') ? 'glnxarm64' : null;
		if (!comsolArch) {
			throw new Error(`Unsupported Linux architecture for COMSOL: ${arch}`);
		}
		return {
			platform: 'linux',
			arch: comsolArch,
			javaRelPaths: [path.join('java', comsolArch, 'jre', 'bin', 'java')],
			compilerCandidates: [{ relPath: path.join('bin', 'comsol'), argsPrefix: ['compile'] }],
			nativeLibRelPath: path.join('lib', comsolArch),
			searchParents: ['/usr/local', homeDir],
		};
	}

	throw new Error(`Unsupported platform for COMSOL: ${platform}-${arch}`);
}

function collectCandidateRoots(spec, explicitRoot, fsImpl) {
	if (explicitRoot) {
		return [path.resolve(explicitRoot)];
	}
	const candidates = [];
	for (const parent of spec.searchParents) {
		try {
			if (!fsImpl.existsSync(parent)) continue;
			const entries = fsImpl.readdirSync(parent, { withFileTypes: true });
			const matched = entries
				.filter((e) => e.isDirectory() && /^comsol/i.test(e.name))
				.map((e) => e.name)
				.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
			for (const name of matched) {
				const subUpper = path.join(parent, name, 'Multiphysics');
				const subLower = path.join(parent, name, 'multiphysics');
				const direct = path.join(parent, name);
				for (const candidate of [subLower, subUpper, direct]) {
					if (fsImpl.existsSync(candidate)) candidates.push(candidate);
				}
			}
		} catch {
			// Ignore unreadable search parent directories.
		}
	}
	return candidates;
}

/**
 * Inspect COMSOL installation layout without spawning COMSOL.
 */
export function detectComsolInstallation({
	comsolRoot,
	platform = process.platform,
	arch = process.arch,
	env = process.env,
	homeDir = os.homedir(),
	fsImpl = fs,
} = {}) {
	let spec;
	try {
		spec = resolvePlatformSpec(platform, arch, homeDir);
	} catch (error) {
		return {
			found: false,
			platform,
			arch,
			comsolRoot: comsolRoot ?? env.COMSOL_ROOT ?? null,
			compiler: null,
			compilerArgsPrefix: [],
			java: null,
			apipluginsDir: null,
			nativeLibDir: null,
			issues: [error.message],
		};
	}

	const explicit = comsolRoot || env.COMSOL_ROOT;
	const roots = collectCandidateRoots(spec, explicit, fsImpl);

	let bestPartial = null;
	for (const root of roots) {
		const compilerMatch = spec.compilerCandidates.find((c) => fsImpl.existsSync(path.join(root, c.relPath)));
		const javaRel = spec.javaRelPaths.find((rel) => fsImpl.existsSync(path.join(root, rel)));
		const apipluginsDir = path.join(root, 'apiplugins');
		const nativeLibDir = path.join(root, spec.nativeLibRelPath);
		const hasApiplugins = fsImpl.existsSync(apipluginsDir);

		const issues = [];
		if (!compilerMatch) {
			issues.push(`COMSOL compiler not found under ${root} (checked ${spec.compilerCandidates.map((c) => c.relPath).join(', ')})`);
		}
		if (!javaRel) {
			issues.push(`COMSOL bundled JRE not found under ${root} (checked ${spec.javaRelPaths.join(', ')})`);
		}
		if (!hasApiplugins) {
			issues.push(`apiplugins directory not found: ${apipluginsDir}`);
		}

		const record = {
			found: issues.length === 0,
			platform: spec.platform,
			arch: spec.arch,
			comsolRoot: root,
			compiler: compilerMatch ? path.join(root, compilerMatch.relPath) : null,
			compilerArgsPrefix: compilerMatch ? compilerMatch.argsPrefix : [],
			java: javaRel ? path.join(root, javaRel) : null,
			apipluginsDir: hasApiplugins ? apipluginsDir : null,
			nativeLibDir,
			issues,
		};

		if (record.found) {
			return record;
		}
		bestPartial = record;
	}

	if (bestPartial) return bestPartial;

	return {
		found: false,
		platform: spec.platform,
		arch: spec.arch,
		comsolRoot: explicit ? path.resolve(explicit) : null,
		compiler: null,
		compilerArgsPrefix: [],
		java: null,
		apipluginsDir: null,
		nativeLibDir: null,
		issues: [
			explicit
				? `Configured COMSOL_ROOT does not exist or is incomplete: ${path.resolve(explicit)}`
				: `COMSOL installation not found in standard locations (${spec.searchParents.join(', ')}). Set comsolRoot in plugin config or COMSOL_ROOT.`,
		],
	};
}

/**
 * Validate package-free Java source rules matching comsol-skills/SKILL.md.
 */
export function validateJavaSource({ code, filePath, className }) {
	let resolvedClassName = className;
	if (!resolvedClassName && filePath) {
		resolvedClassName = path.basename(filePath, path.extname(filePath));
	}
	if (!resolvedClassName || !JAVA_IDENT_RE.test(resolvedClassName)) {
		throw new Error(`Class name must be a valid Java identifier (got "${resolvedClassName ?? ''}")`);
	}

	const source = String(code ?? '');
	if (!source.trim()) {
		throw new Error('Java source is empty');
	}

	const lines = source.replace(/\r\n/g, '\n').split('\n');
	for (const line of lines) {
		if (/^\s*package\s+/.test(line)) {
			throw new Error('package declarations are not allowed in COMSOL API client files');
		}
	}

	const classPattern = new RegExp(`\\bpublic\\s+class\\s+${resolvedClassName}\\b`);
	if (!classPattern.test(source)) {
		throw new Error(`public class ${resolvedClassName} not found in Java source`);
	}

	return {
		className: resolvedClassName,
		source,
	};
}

/**
 * Extract structured markers printed by COMSOL Java interactions.
 */
export function parseStdoutMarkers(stdout) {
	const modelTags = [];
	const savedPaths = [];
	const imagePaths = [];
	const params = {};
	let noModel = false;
	let geomProblems = null;
	let modelExists = null;

	for (const rawLine of String(stdout ?? '').replace(/\r\n/g, '\n').split('\n')) {
		const line = rawLine.trim();
		if (line.startsWith('MODEL_TAG ')) {
			modelTags.push(line.slice('MODEL_TAG '.length).trim());
		} else if (line === 'NO_MODEL') {
			noModel = true;
		} else if (line.startsWith('MODEL_EXISTS ')) {
			modelExists = line.slice('MODEL_EXISTS '.length).trim();
		} else if (line.startsWith('GEOM_PROBLEMS ')) {
			const parsed = Number.parseInt(line.slice('GEOM_PROBLEMS '.length).trim(), 10);
			if (!Number.isNaN(parsed)) geomProblems = parsed;
		} else if (line.startsWith('SAVED ')) {
			savedPaths.push(line.slice('SAVED '.length).trim());
		} else if (line.startsWith('IMAGE ')) {
			imagePaths.push(line.slice('IMAGE '.length).trim());
		} else if (line.startsWith('PARAM ')) {
			const rest = line.slice('PARAM '.length);
			const eq = rest.indexOf('=');
			if (eq > 0) {
				params[rest.slice(0, eq).trim()] = rest.slice(eq + 1).trim();
			}
		}
	}

	return {
		modelTags,
		noModel,
		modelExists,
		geomProblems,
		savedPaths,
		imagePaths,
		params,
	};
}

/**
 * Non-destructive TCP reachability probe for mphserver.
 */
export function checkComsolServer({ host = 'localhost', port = 2036, timeoutMs = 2500 } = {}) {
	return new Promise((resolve) => {
		const startedAt = Date.now();
		let settled = false;
		const socket = new net.Socket();

		const finish = (result) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch {
				// ignore
			}
			resolve(result);
		};

		socket.setTimeout(timeoutMs);
		socket.once('connect', () => {
			finish({
				reachable: true,
				host,
				port,
				latencyMs: Date.now() - startedAt,
			});
		});
		socket.once('timeout', () => {
			finish({
				reachable: false,
				host,
				port,
				latencyMs: Date.now() - startedAt,
				error: `Connection timed out after ${timeoutMs} ms`,
			});
		});
		socket.once('error', (err) => {
			finish({
				reachable: false,
				host,
				port,
				latencyMs: Date.now() - startedAt,
				error: err.message,
			});
		});
		socket.connect(port, host);
	});
}

function formatRunStamp(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return (
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
		`${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
	);
}

async function createUniqueRunDir(runsRoot, className) {
	await mkdir(runsRoot, { recursive: true });
	const baseStamp = formatRunStamp();
	for (let attempt = 0; attempt < 100; attempt++) {
		const suffix = attempt === 0 ? '' : `-${attempt}`;
		const candidate = path.join(runsRoot, `${baseStamp}-${className}${suffix}`);
		if (!fs.existsSync(candidate)) {
			await mkdir(candidate, { recursive: true });
			return candidate;
		}
	}
	throw new Error(`Could not allocate unique run directory under ${runsRoot}`);
}

function quoteCmdArg(arg) {
	const s = String(arg);
	if (s === '') return '""';
	if (!/[\s"&|<>^();]/.test(s)) return s;
	return `"${s.replace(/"/g, '\\"')}"`;
}

function execProcess(command, args, { cwd, env, timeoutMs, signal }) {
	return new Promise((resolve, reject) => {
		const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
		const child = isWinBatch
			? spawn(
				process.env.ComSpec || 'cmd.exe',
				['/d', '/s', '/c', `"${[quoteCmdArg(command), ...args.map(quoteCmdArg)].join(' ')}"`],
				{
					cwd,
					env,
					windowsHide: true,
					windowsVerbatimArguments: true,
				}
			)
			: spawn(command, args, {
				cwd,
				env,
				shell: false,
				windowsHide: true,
			});

		const chunks = [];
		let timedOut = false;
		let aborted = false;

		child.stdout?.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
		child.stderr?.on('data', (chunk) => chunks.push(Buffer.from(chunk)));

		const killChild = () => {
			try {
				child.kill('SIGTERM');
			} catch {
				// ignore
			}
		};

		const timer = timeoutMs > 0
			? setTimeout(() => {
				timedOut = true;
				killChild();
			}, timeoutMs)
			: null;

		const onAbort = () => {
			aborted = true;
			killChild();
		};
		if (signal) {
			if (signal.aborted) {
				aborted = true;
				killChild();
			} else {
				signal.addEventListener('abort', onAbort, { once: true });
			}
		}

		child.once('error', (err) => {
			if (timer) clearTimeout(timer);
			if (signal) signal.removeEventListener('abort', onAbort);
			reject(err);
		});

		child.once('close', (code) => {
			if (timer) clearTimeout(timer);
			if (signal) signal.removeEventListener('abort', onAbort);
			resolve({
				exitCode: code ?? 1,
				output: Buffer.concat(chunks).toString('utf8'),
				timedOut,
				aborted,
			});
		});
	});
}

/**
 * Compile and run a package-free COMSOL Java interaction cross-platform.
 */
export async function runComsolJava({
	cwd = process.cwd(),
	filePath,
	code,
	className,
	host = 'localhost',
	port = 2036,
	user,
	password,
	runsDir = 'comsol-api-runs',
	comsolRoot,
	timeoutMs = 300_000,
	signal,
	platform = process.platform,
	arch = process.arch,
	env = process.env,
} = {}) {
	if (!filePath && !code) {
		throw new Error('Provide either filePath or code');
	}
	if ((user && !password) || (!user && password)) {
		throw new Error('Both user and password must be provided together when authenticating');
	}

	const resolvedCwd = path.resolve(cwd);
	let sourceText = code;
	let resolvedSrcPath;
	if (filePath) {
		resolvedSrcPath = path.isAbsolute(filePath) ? path.normalize(filePath) : path.resolve(resolvedCwd, filePath);
		if (!fs.existsSync(resolvedSrcPath)) {
			throw new Error(`Java file not found: ${resolvedSrcPath}`);
		}
		if (!sourceText) {
			sourceText = await readFile(resolvedSrcPath, 'utf8');
		}
	}

	const validated = validateJavaSource({
		code: sourceText,
		filePath: resolvedSrcPath,
		className,
	});

	const install = detectComsolInstallation({ comsolRoot, platform, arch, env });
	if (!install.found) {
		throw new Error(`COMSOL installation check failed: ${install.issues.join('; ')}`);
	}

	const runsRoot = path.isAbsolute(runsDir) ? path.normalize(runsDir) : path.resolve(resolvedCwd, runsDir);
	const runDir = await createUniqueRunDir(runsRoot, validated.className);
	const javaDest = path.join(runDir, `${validated.className}.java`);
	const progressPath = path.join(runDir, 'progress.log');
	const compileLogPath = path.join(runDir, 'compile.log');
	const stdoutLogPath = path.join(runDir, 'stdout.log');

	if (resolvedSrcPath && !code) {
		await copyFile(resolvedSrcPath, javaDest);
	} else {
		await writeFile(javaDest, validated.source, 'utf8');
	}
	await writeFile(progressPath, '', 'utf8');

	// Step 1: Compile
	const compileArgs = [...install.compilerArgsPrefix, `${validated.className}.java`];
	const compileRes = await execProcess(install.compiler, compileArgs, {
		cwd: runDir,
		env,
		timeoutMs,
		signal,
	});
	await writeFile(compileLogPath, compileRes.output, 'utf8');

	const classFile = path.join(runDir, `${validated.className}.class`);
	if (compileRes.aborted || compileRes.timedOut || compileRes.exitCode !== 0 || !fs.existsSync(classFile)) {
		return {
			ok: false,
			stage: 'compile',
			exitCode: compileRes.exitCode,
			timedOut: compileRes.timedOut,
			aborted: compileRes.aborted,
			className: validated.className,
			runDir,
			javaPath: javaDest,
			compileLogPath,
			stdoutLogPath,
			progressLogPath: progressPath,
			compileLog: truncateLog(compileRes.output),
			stdout: '',
			progress: '',
			markers: parseStdoutMarkers(''),
			comsolRoot: install.comsolRoot,
			server: `${host}:${port}`,
		};
	}

	// Step 2: Execute with bundled JRE
	const classpath = `${runDir}${path.delimiter}${path.join(install.apipluginsDir, '*')}`;
	const javaArgs = [
		'-Djava.awt.headless=true',
		`-Djava.library.path=${install.nativeLibDir}`,
		'-classpath',
		classpath,
		validated.className,
		host,
		String(port),
		progressPath,
	];
	if (user && password) {
		javaArgs.push(user, password);
	}

	const runRes = await execProcess(install.java, javaArgs, {
		cwd: runDir,
		env,
		timeoutMs,
		signal,
	});
	await writeFile(stdoutLogPath, runRes.output, 'utf8');

	let progressText = '';
	try {
		progressText = await readFile(progressPath, 'utf8');
	} catch {
		progressText = '';
	}

	const markers = parseStdoutMarkers(runRes.output);
	return {
		ok: !runRes.aborted && !runRes.timedOut && runRes.exitCode === 0,
		stage: 'run',
		exitCode: runRes.exitCode,
		timedOut: runRes.timedOut,
		aborted: runRes.aborted,
		className: validated.className,
		runDir,
		javaPath: javaDest,
		compileLogPath,
		stdoutLogPath,
		progressLogPath: progressPath,
		compileLog: truncateLog(compileRes.output),
		stdout: truncateLog(runRes.output),
		progress: truncateLog(progressText),
		markers,
		comsolRoot: install.comsolRoot,
		server: `${host}:${port}`,
	};
}
