import assert from 'node:assert/strict';
import test from 'node:test';
import { validateJavaSource } from '../lib/comsol-runtime.js';
import {
	buildCumulativeSumExpr,
	buildLayerIndexExpr,
	generateModelCardJava,
	validateModelCard,
} from '../lib/model-card.js';

const LAYER_STACK_CARD = {
	action: 'create',
	replace: false,
	label: 'TPS Layer Stack',
	save: 'comsol/tps_layer_stack.mph',
	length_unit: 'mm',
	parameters: [
		{ name: 'L', expr: '50[mm]', descr: 'Length' },
		{ name: 'h_al', expr: '2[mm]', descr: 'Al' },
		{ name: 'h_glue', expr: '0.25[mm]', descr: 'Glue' },
		{ name: 'h_sip', expr: '3[mm]', descr: 'SIP' },
		{ name: 'h_tile', expr: '20[mm]', descr: 'Tile' },
	],
	geometry: {
		component: 'comp1',
		tag: 'geom1',
		dimension: 2,
		finalize: 'union',
		stack: {
			width: 'L',
			x: '0',
			layers: [
				{ tag: 'r_al', label: 'Al', height: 'h_al', color: [0.62, 0.71, 0.8] },
				{ tag: 'r_g1', label: 'Glue 1', height: 'h_glue', color: [0.95, 0.45, 0.1] },
				{ tag: 'r_sip', label: 'SIP', height: 'h_sip', color: [0.18, 0.62, 0.36] },
				{ tag: 'r_g2', label: 'Glue 2', height: 'h_glue', color: [0.95, 0.55, 0.15] },
				{ tag: 'r_tile', label: 'Tile', height: 'h_tile', color: [0.72, 0.28, 0.22] },
			],
		},
	},
	mesh: {
		tag: 'mesh1',
		hmax: '0.2',
		hmin: '0.05',
	},
	plot: {
		png: 'comsol/tps_layer_stack.png',
		title: 'Layer stack',
		width_px: 1600,
		height_px: 900,
	},
};

test('cumulative sum and surface layer index expressions match model-card.md', () => {
	assert.equal(buildCumulativeSumExpr(['h_al', 'h_glue', 'h_sip', 'h_glue']), 'h_al+2*h_glue+h_sip');
	assert.equal(
		buildLayerIndexExpr(['h_al', 'h_glue', 'h_sip']),
		'if(y<h_al,1,if(y<h_al+h_glue,2,3))'
	);
});

test('generateModelCardJava builds valid package-free Java for layer-stack card', () => {
	const result = generateModelCardJava(LAYER_STACK_CARD, {
		className: 'BuildTpsStack',
		cwd: 'E:\\work',
	});
	assert.equal(result.warnings.length, 0);
	assert.doesNotThrow(() => validateJavaSource({ code: result.code, className: 'BuildTpsStack' }));
	assert.match(result.code, /geom\.lengthUnit\("mm"\)/);
	assert.match(result.code, /"h_al\+2\*h_glue\+h_sip"/);
	assert.match(result.code, /mesh\.create\("ftri1", "FreeTri"\)/);
	assert.match(result.code, /set\("pngfilename", pngFile\.getAbsolutePath\(\)\)/);
	assert.match(result.code, /ModelUtil\.disconnect\(\)/);
	assert.match(result.code, /System\.exit\(exitCode\)/);
});

test('validateModelCard flags hmax > 0.8 * thinnest layer and rejects malformed cards', () => {
	const thickMesh = structuredClone(LAYER_STACK_CARD);
	thickMesh.mesh.hmax = '0.5'; // > 0.8 * 0.25 = 0.2
	const res = validateModelCard(thickMesh);
	assert.equal(res.warnings.length, 1);
	assert.match(res.warnings[0], /exceeds 0\.8/);

	assert.throws(() => validateModelCard({ action: 'delete' }), /"create" or "update"/);
	assert.throws(
		() => validateModelCard({ action: 'create', geometry: { component: 'comp1', tag: 'geom1', dimension: 2, finalize: 'union' } }),
		/must provide either "stack" or non-empty "parts"/
	);
});

test('generateModelCardJava supports 3D parts and update mode', () => {
	const card3d = {
		action: 'update',
		save: 'out/block3d.mph',
		geometry: {
			component: 'comp1',
			tag: 'geom1',
			dimension: 3,
			finalize: 'assembly',
			parts: [
				{ tag: 'blk1', type: 'Block', size: ['10', '20', '5'], pos: ['0', '0', '0'] },
			],
		},
		mesh: { tag: 'mesh1', hmax: '1.0', hmin: '0.1' },
	};
	const gen = generateModelCardJava(card3d, { className: 'UpdateBlock3D', cwd: 'E:\\work' });
	assert.doesNotThrow(() => validateJavaSource({ code: gen.code, className: 'UpdateBlock3D' }));
	assert.match(gen.code, /mesh\.create\("ftet1", "FreeTet"\)/);
	assert.match(gen.code, /System\.out\.println\("NO_MODEL"\)/);
});
