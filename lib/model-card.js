import path from 'node:path';

const JAVA_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertNonEmptyString(value, fieldName) {
	if (typeof value !== 'string' || value.trim() === '') {
		throw new Error(`Model card missing required string field: ${fieldName}`);
	}
	return value.trim();
}

function assertIdentifier(value, fieldName) {
	const s = assertNonEmptyString(value, fieldName);
	if (!JAVA_IDENT_RE.test(s)) {
		throw new Error(`Model card field "${fieldName}" must be a valid identifier (got "${s}")`);
	}
	return s;
}

function escapeJavaString(value) {
	return String(value)
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n');
}

function javaStr(value) {
	return `"${escapeJavaString(value)}"`;
}

function validateColor(color, fieldName) {
	if (color === undefined) return undefined;
	if (!Array.isArray(color) || color.length !== 3) {
		throw new Error(`Model card field "${fieldName}" must be a 3-element [r, g, b] array`);
	}
	return color.map((c, idx) => {
		if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1) {
			throw new Error(`Model card field "${fieldName}[${idx}]" must be a number in [0, 1]`);
		}
		return c;
	});
}

function parseLeadingNumber(expr) {
	if (typeof expr === 'number' && Number.isFinite(expr)) return expr;
	if (typeof expr !== 'string') return undefined;
	const m = expr.trim().match(/^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
	return m ? Number(m[1]) : undefined;
}

function buildCumulativeSumExpr(terms) {
	if (terms.length === 0) return '0';
	const counts = new Map();
	const order = [];
	for (const t of terms) {
		if (!counts.has(t)) order.push(t);
		counts.set(t, (counts.get(t) ?? 0) + 1);
	}
	return order
		.map((t) => {
			const n = counts.get(t);
			return n === 1 ? t : `${n}*${t}`;
		})
		.join('+');
}

function buildLayerIndexExpr(heightTerms) {
	// Nested if(y<h0,1,if(y<h0+h1,2,...,N))
	const n = heightTerms.length;
	if (n === 1) return '1';
	let expr = String(n);
	for (let i = n - 2; i >= 0; i--) {
		const threshold = buildCumulativeSumExpr(heightTerms.slice(0, i + 1));
		expr = `if(y<${threshold},${i + 1},${expr})`;
	}
	return expr;
}

/**
 * Validate and normalize a Model Card specification according to model-card.md.
 */
export function validateModelCard(rawCard) {
	if (!rawCard || typeof rawCard !== 'object' || Array.isArray(rawCard)) {
		throw new Error('Model card must be an object');
	}

	const action = assertNonEmptyString(rawCard.action ?? 'create', 'action');
	if (action !== 'create' && action !== 'update') {
		throw new Error(`Model card "action" must be "create" or "update" (got "${action}")`);
	}

	const replace = Boolean(rawCard.replace ?? false);
	const label = typeof rawCard.label === 'string' ? rawCard.label : '';
	const save = rawCard.save !== undefined ? assertNonEmptyString(rawCard.save, 'save') : undefined;
	const lengthUnit = rawCard.length_unit !== undefined
		? assertNonEmptyString(rawCard.length_unit, 'length_unit')
		: undefined;

	const parameters = [];
	if (rawCard.parameters !== undefined) {
		if (!Array.isArray(rawCard.parameters)) {
			throw new Error('Model card "parameters" must be an array');
		}
		for (let i = 0; i < rawCard.parameters.length; i++) {
			const p = rawCard.parameters[i];
			if (!p || typeof p !== 'object') {
				throw new Error(`Model card parameters[${i}] must be an object`);
			}
			const pName = assertIdentifier(p.name, `parameters[${i}].name`);
			const expr = assertNonEmptyString(String(p.expr ?? ''), `parameters[${i}].expr`);
			const descr = typeof p.descr === 'string' ? p.descr : '';
			parameters.push({ name: pName, expr, descr });
		}
	}

	let geometry;
	if (rawCard.geometry !== undefined) {
		const g = rawCard.geometry;
		if (!g || typeof g !== 'object') {
			throw new Error('Model card "geometry" must be an object');
		}
		const component = assertIdentifier(g.component ?? 'comp1', 'geometry.component');
		const tag = assertIdentifier(g.tag ?? 'geom1', 'geometry.tag');
		const dimension = g.dimension;
		if (dimension !== 2 && dimension !== 3) {
			throw new Error('Model card "geometry.dimension" must be 2 or 3');
		}
		const finalize = assertNonEmptyString(g.finalize ?? 'union', 'geometry.finalize');
		if (finalize !== 'union' && finalize !== 'assembly') {
			throw new Error('Model card "geometry.finalize" must be "union" or "assembly"');
		}

		const hasStack = g.stack !== undefined && g.stack !== null;
		const hasParts = Array.isArray(g.parts) && g.parts.length > 0;
		if (hasStack && hasParts) {
			throw new Error('Model card "geometry" cannot specify both "stack" and non-empty "parts"');
		}
		if (!hasStack && !hasParts) {
			throw new Error('Model card "geometry" must provide either "stack" or non-empty "parts"');
		}

		let stack;
		let parts;
		if (hasStack) {
			if (dimension !== 2) {
				throw new Error('Model card "geometry.stack" supports dimension: 2 only; use "parts" for 3D');
			}
			const width = assertNonEmptyString(String(g.stack.width ?? ''), 'geometry.stack.width');
			const x = assertNonEmptyString(String(g.stack.x ?? '0'), 'geometry.stack.x');
			if (!Array.isArray(g.stack.layers) || g.stack.layers.length === 0) {
				throw new Error('Model card "geometry.stack.layers" must be a non-empty array');
			}
			const layers = g.stack.layers.map((layer, i) => {
				if (!layer || typeof layer !== 'object') {
					throw new Error(`Model card geometry.stack.layers[${i}] must be an object`);
				}
				return {
					tag: assertIdentifier(layer.tag, `geometry.stack.layers[${i}].tag`),
					label: typeof layer.label === 'string' ? layer.label : '',
					height: assertNonEmptyString(String(layer.height ?? ''), `geometry.stack.layers[${i}].height`),
					color: validateColor(layer.color, `geometry.stack.layers[${i}].color`),
				};
			});
			stack = { width, x, layers };
		} else {
			parts = g.parts.map((part, i) => {
				if (!part || typeof part !== 'object') {
					throw new Error(`Model card geometry.parts[${i}] must be an object`);
				}
				const type = assertNonEmptyString(part.type ?? (dimension === 2 ? 'Rectangle' : 'Block'), `geometry.parts[${i}].type`);
				if (!Array.isArray(part.size) || part.size.length !== dimension) {
					throw new Error(`Model card geometry.parts[${i}].size must have ${dimension} elements`);
				}
				if (!Array.isArray(part.pos) || part.pos.length !== dimension) {
					throw new Error(`Model card geometry.parts[${i}].pos must have ${dimension} elements`);
				}
				return {
					tag: assertIdentifier(part.tag, `geometry.parts[${i}].tag`),
					label: typeof part.label === 'string' ? part.label : '',
					type,
					size: part.size.map((s, idx) => assertNonEmptyString(String(s), `geometry.parts[${i}].size[${idx}]`)),
					pos: part.pos.map((pVal, idx) => assertNonEmptyString(String(pVal), `geometry.parts[${i}].pos[${idx}]`)),
					color: validateColor(part.color, `geometry.parts[${i}].color`),
				};
			});
		}

		geometry = { component, tag, dimension, finalize, stack, parts };
	}

	let mesh;
	if (rawCard.mesh !== undefined) {
		const m = rawCard.mesh;
		if (!m || typeof m !== 'object') {
			throw new Error('Model card "mesh" must be an object');
		}
		mesh = {
			tag: assertIdentifier(m.tag ?? 'mesh1', 'mesh.tag'),
			hmax: assertNonEmptyString(String(m.hmax ?? ''), 'mesh.hmax'),
			hmin: assertNonEmptyString(String(m.hmin ?? ''), 'mesh.hmin'),
		};
	}

	let plot;
	if (rawCard.plot !== undefined) {
		const pl = rawCard.plot;
		if (!pl || typeof pl !== 'object') {
			throw new Error('Model card "plot" must be an object');
		}
		const widthPx = pl.width_px ?? 1600;
		const heightPx = pl.height_px ?? 900;
		if (!Number.isInteger(widthPx) || widthPx <= 0 || !Number.isInteger(heightPx) || heightPx <= 0) {
			throw new Error('Model card "plot.width_px" and "plot.height_px" must be positive integers');
		}
		plot = {
			png: assertNonEmptyString(pl.png, 'plot.png'),
			title: typeof pl.title === 'string' ? pl.title : '',
			width_px: widthPx,
			height_px: heightPx,
		};
	}

	// Non-blocking advisory checks (e.g., hmax <= 0.8 * thinnest layer)
	const warnings = [];
	if (geometry?.stack && mesh) {
		const paramMap = new Map(parameters.map((p) => [p.name, p.expr]));
		const layerNums = geometry.stack.layers
			.map((l) => parseLeadingNumber(paramMap.get(l.height) ?? l.height))
			.filter((v) => v !== undefined && v > 0);
		const hmaxNum = parseLeadingNumber(mesh.hmax);
		if (layerNums.length > 0 && hmaxNum !== undefined) {
			const minLayer = Math.min(...layerNums);
			if (hmaxNum > 0.8 * minLayer + 1e-12) {
				warnings.push(
					`mesh.hmax (${hmaxNum}) exceeds 0.8 * thinnest layer (${(0.8 * minLayer).toPrecision(4)}); thin layers may have no mesh elements`
				);
			}
		}
	}

	return {
		card: {
			action,
			replace,
			label,
			save,
			length_unit: lengthUnit,
			parameters,
			geometry,
			mesh,
			plot,
		},
		warnings,
	};
}

function resolveAbsoluteOutput(targetPath, baseDir) {
	if (path.isAbsolute(targetPath)) return path.normalize(targetPath);
	return path.resolve(baseDir, targetPath);
}

/**
 * Generate a self-contained, package-free Java source file from a validated Model Card.
 */
export function generateModelCardJava(rawCard, options = {}) {
	const className = assertIdentifier(options.className ?? 'BuildFromModelCard', 'className');
	const baseDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
	const { card, warnings } = validateModelCard(rawCard);

	const lines = [];
	const push = (line = '') => lines.push(line);

	push('import com.comsol.model.*;');
	push('import com.comsol.model.util.*;');
	push('import java.io.File;');
	push('');
	push(`public class ${className} {`);
	push('  public static void main(String[] args) {');
	push('    String host = args[0];');
	push('    int port = Integer.parseInt(args[1]);');
	push('    String progressPath = args[2];');
	push('    int exitCode = 0;');
	push('    try {');
	push('      if (args.length >= 5) {');
	push('        ModelUtil.connect(host, port, args[3], args[4]);');
	push('      } else {');
	push('        ModelUtil.connect(host, port);');
	push('      }');
	push('      ModelUtil.showProgress(progressPath);');
	push('      String[] tags = ModelUtil.tags();');
	push('      for (String t : tags) {');
	push('        System.out.println("MODEL_TAG " + t);');
	push('      }');

	if (card.action === 'create') {
		if (card.replace) {
			push('      for (String t : tags) {');
			push('        ModelUtil.remove(t);');
			push('      }');
			push('      Model model = ModelUtil.create("Model");');
		} else {
			push('      if (tags.length > 0) {');
			push('        System.out.println("MODEL_EXISTS " + tags[0]);');
			push('        return;');
			push('      }');
			push('      Model model = ModelUtil.create("Model");');
		}
		if (card.label) {
			push(`      model.label(${javaStr(card.label)});`);
		}
	} else {
		push('      if (tags.length == 0) {');
		push('        System.out.println("NO_MODEL");');
		push('        exitCode = 2;');
		push('        return;');
		push('      }');
		push('      Model model = ModelUtil.model(tags[0]);');
		if (card.label) {
			push(`      model.label(${javaStr(card.label)});`);
		}
	}

	if (card.parameters.length > 0) {
		push('');
		push('      // Parameters');
		for (const p of card.parameters) {
			push(`      model.param().set(${javaStr(p.name)}, ${javaStr(p.expr)}, ${javaStr(p.descr)});`);
		}
	}

	if (card.geometry) {
		const g = card.geometry;
		push('');
		push('      // Geometry');
		if (card.action === 'update') {
			push(`      ModelNode comp = null;`);
			push(`      for (String ct : model.component().tags()) {`);
			push(`        if (ct.equals(${javaStr(g.component)})) { comp = model.component(ct); break; }`);
			push(`      }`);
			push(`      if (comp == null) comp = model.component().create(${javaStr(g.component)}, true);`);
			push(`      GeomSequence geom = null;`);
			push(`      for (String gt : comp.geom().tags()) {`);
			push(`        if (gt.equals(${javaStr(g.tag)})) { geom = comp.geom(gt); break; }`);
			push(`      }`);
			push(`      if (geom == null) geom = comp.geom().create(${javaStr(g.tag)}, ${g.dimension});`);
		} else {
			push(`      model.component().create(${javaStr(g.component)}, true);`);
			push(`      GeomSequence geom = model.component(${javaStr(g.component)}).geom().create(${javaStr(g.tag)}, ${g.dimension});`);
		}
		if (card.length_unit) {
			push(`      geom.lengthUnit(${javaStr(card.length_unit)});`);
		}

		const features = [];
		if (g.stack) {
			const acc = [];
			for (const layer of g.stack.layers) {
				const yExpr = acc.length === 0 ? '0' : buildCumulativeSumExpr(acc);
				features.push({
					tag: layer.tag,
					label: layer.label,
					type: 'Rectangle',
					size: [g.stack.width, layer.height],
					pos: [g.stack.x, yExpr],
					color: layer.color,
				});
				acc.push(layer.height);
			}
		} else {
			features.push(...g.parts);
		}

		for (const f of features) {
			if (card.action === 'update') {
				push(`      try { geom.feature(${javaStr(f.tag)}); } catch (Exception missing) { geom.feature().create(${javaStr(f.tag)}, ${javaStr(f.type)}); }`);
			} else {
				push(`      geom.feature().create(${javaStr(f.tag)}, ${javaStr(f.type)});`);
			}
			push(`      geom.feature(${javaStr(f.tag)}).set("size", new String[] {${f.size.map(javaStr).join(', ')}});`);
			push(`      geom.feature(${javaStr(f.tag)}).set("pos", new String[] {${f.pos.map(javaStr).join(', ')}});`);
			if (f.label) {
				push(`      geom.feature(${javaStr(f.tag)}).label(${javaStr(f.label)});`);
			}
			if (f.color) {
				push(`      geom.feature(${javaStr(f.tag)}).set("color", "custom");`);
				push(`      geom.feature(${javaStr(f.tag)}).set("customcolor", new double[] {${f.color.join(', ')}});`);
			}
		}

		push(`      geom.feature("fin").set("action", ${javaStr(g.finalize)});`);
		push('      geom.run();');
		push('      int geomProblems = geom.problems().length;');
		push('      System.out.println("GEOM_PROBLEMS " + geomProblems);');
		push('      if (geomProblems != 0) {');
		push('        exitCode = 3;');
		push('        return;');
		push('      }');
	}

	if (card.mesh) {
		const m = card.mesh;
		const comp = card.geometry?.component ?? 'comp1';
		const is3d = card.geometry?.dimension === 3;
		const meshOp = is3d ? 'FreeTet' : 'FreeTri';
		const meshFeat = is3d ? 'ftet1' : 'ftri1';
		push('');
		push('      // Mesh');
		if (card.action === 'update') {
			push(`      MeshSequence mesh = null;`);
			push(`      for (String mt : model.component(${javaStr(comp)}).mesh().tags()) {`);
			push(`        if (mt.equals(${javaStr(m.tag)})) { mesh = model.component(${javaStr(comp)}).mesh(mt); break; }`);
			push(`      }`);
			push(`      if (mesh == null) {`);
			push(`        mesh = model.component(${javaStr(comp)}).mesh().create(${javaStr(m.tag)});`);
			push(`        mesh.create(${javaStr(meshFeat)}, ${javaStr(meshOp)});`);
			push('      }');
		} else {
			push(`      MeshSequence mesh = model.component(${javaStr(comp)}).mesh().create(${javaStr(m.tag)});`);
			push(`      mesh.create(${javaStr(meshFeat)}, ${javaStr(meshOp)});`);
		}
		push('      mesh.feature("size").set("custom", "on");');
		push(`      mesh.feature("size").set("hmax", ${javaStr(m.hmax)});`);
		push(`      mesh.feature("size").set("hmin", ${javaStr(m.hmin)});`);
		push('      mesh.run();');
	}

	if (card.plot) {
		const pl = card.plot;
		const meshTag = card.mesh?.tag ?? 'mesh1';
		const is3d = card.geometry?.dimension === 3;
		const pgType = is3d ? 'PlotGroup3D' : 'PlotGroup2D';
		const layerCount = card.geometry?.stack ? card.geometry.stack.layers.length : 1;
		const surfaceExpr = card.geometry?.stack
			? buildLayerIndexExpr(card.geometry.stack.layers.map((l) => l.height))
			: '1';
		const absPng = resolveAbsoluteOutput(pl.png, baseDir);

		push('');
		push('      // Plot & Image Export');
		push(`      File pngFile = new File(${javaStr(absPng)});`);
		push('      if (pngFile.getParentFile() != null) pngFile.getParentFile().mkdirs();');
		push(`      model.result().dataset().create("meshds", "Mesh");`);
		push(`      model.result().dataset("meshds").set("mesh", ${javaStr(meshTag)});`);
		push(`      model.result().create("pg1", ${javaStr(pgType)});`);
		push('      model.result("pg1").set("data", "meshds");');
		push('      model.result("pg1").set("titletype", "manual");');
		push(`      model.result("pg1").set("title", ${javaStr(pl.title)});`);
		push('      model.result("pg1").create("surf1", "Surface");');
		push(`      model.result("pg1").feature("surf1").set("expr", ${javaStr(surfaceExpr)});`);
		push('      model.result("pg1").feature("surf1").set("coloring", "colortable");');
		push('      model.result("pg1").feature("surf1").set("colortable", "Rainbow");');
		push('      model.result("pg1").feature("surf1").set("smooth", "none");');
		push('      model.result("pg1").feature("surf1").set("rangecoloractive", "on");');
		push('      model.result("pg1").feature("surf1").set("rangecolormin", "1");');
		push(`      model.result("pg1").feature("surf1").set("rangecolormax", ${javaStr(String(layerCount))});`);
		push('      model.result("pg1").run();');
		push('      model.result().export().create("img1", "Image");');
		push('      model.result().export("img1").set("plotgroup", "pg1");');
		push('      model.result().export("img1").set("pngfilename", pngFile.getAbsolutePath());');
		push('      model.result().export("img1").set("imagetype", "png");');
		push('      model.result().export("img1").set("size", "manualweb");');
		push('      model.result().export("img1").set("unit", "px");');
		push(`      model.result().export("img1").set("width", ${pl.width_px});`);
		push(`      model.result().export("img1").set("height", ${pl.height_px});`);
		push('      model.result().export("img1").set("zoomextents", "on");');
		push('      model.result().export("img1").set("antialias", "on");');
		push('      model.result().export("img1").run();');
		push('      System.out.println("IMAGE " + pngFile.getAbsolutePath());');
	}

	if (card.save) {
		const absMph = resolveAbsoluteOutput(card.save, baseDir);
		push('');
		push('      // Save Model');
		push(`      File mphFile = new File(${javaStr(absMph)});`);
		push('      if (mphFile.getParentFile() != null) mphFile.getParentFile().mkdirs();');
		push('      model.save(mphFile.getAbsolutePath());');
		push('      System.out.println("SAVED " + mphFile.getAbsolutePath());');
	}

	push('    } catch (Exception e) {');
	push('      e.printStackTrace(System.err);');
	push('      exitCode = 1;');
	push('    } finally {');
	push('      try {');
	push('        ModelUtil.disconnect();');
	push('      } catch (Throwable ignored) {}');
	push('      System.exit(exitCode);');
	push('    }');
	push('  }');
	push('}');

	return {
		className,
		code: lines.join('\n') + '\n',
		card,
		warnings,
	};
}

export { buildLayerIndexExpr, buildCumulativeSumExpr };
