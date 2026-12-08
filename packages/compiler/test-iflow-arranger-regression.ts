/**
 * Regression test - iFlow auto-arrange at compile time (ported cpi-ai-viewer engine)
 *
 * Covers:
 *   1. compileToZip() / compileToZipWithReport() return an ALREADY ARRANGED .zip:
 *      - receivers sit above the Integration Process (receiverGap 50 from the pool top)
 *      - zero overlapping steps inside any process or subprocess
 *      - every sequence / message connector starts and ends on its source / target
 *   2. Semantic BPMN is preserved: removing dc:Bounds and di:waypoint from the
 *      arranged .iflw yields exactly the generator's .iflw (same elements, attributes, text).
 *   3. Non-.iflw entries (MANIFEST.MF, parameters.prop, scripts, ...) are byte-identical.
 *   4. Settings: defaults (receiverPlacement 'above', receiverGap 50), overrides
 *      (receiverPlacement 'right'), and layout:false keeps the generator's coordinates.
 *   5. Determinism, and idempotence (re-arranging an arranged .iflw changes nothing).
 *   6. Safety: a routing loop, malformed XML and broken/empty ZIPs are returned UNCHANGED
 *      with a warning and never throw; invalid settings throw.
 */

import AdmZip from 'adm-zip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import {
    fromJson,
    compile,
    compileToZip,
    compileToZipWithReport,
    arrangeIflwXml,
    arrangeIflowZip,
    normalizeSettings,
    DEFAULT_LAYOUT_SETTINGS,
    IFlowJson
} from './src/index';

let failures = 0;

function assert(condition: boolean, message: string): void {
    if (condition) {
        console.log(`  PASS: ${message}`);
    } else {
        console.error(`  FAIL: ${message}`);
        failures++;
    }
}

/** Two-stage routing: sender -> ContentModifier -> Router -> two handlers -> receiver. */
function routerFlow(): IFlowJson {
    return {
        name: 'ArrangeRouterFlow',
        sender: { type: 'HTTPS', config: { name: 'HTTPS', system: 'Postman', address: '/route' } },
        receiver: { type: 'HTTP', config: { system: 'S4', url: 'https://example.com/orders', authentication: 'None' } },
        components: [
            { id: 'prepare', type: 'ContentModifier', config: { name: 'Prepare', body: 'hi', bodyType: 'expression' } },
            {
                id: 'route',
                type: 'Router',
                config: {
                    name: 'Route by Type',
                    routes: [{ condition: "${header.type} == 'A'", target: 'handlerA' }],
                    defaultRoute: { target: 'handlerB' }
                }
            },
            { id: 'handlerA', type: 'ContentModifier', config: { name: 'Handler A' } },
            { id: 'handlerB', type: 'ContentModifier', config: { name: 'Handler B' } }
        ],
        connections: [
            { from: 'sender', to: 'prepare' },
            { from: 'prepare', to: 'route' },
            { from: 'route', to: 'handlerA' },
            { from: 'route', to: 'handlerB' },
            { from: 'handlerA', to: 'receiver' },
            { from: 'handlerB', to: 'receiver' }
        ]
    } as IFlowJson;
}

/** Linear flow with a request-reply call to a second system (HttpCall -> external receiver). */
function requestReplyFlow(): IFlowJson {
    return {
        name: 'ArrangeRequestReplyFlow',
        sender: { type: 'HTTPS', config: { name: 'HTTPS', system: 'Postman', address: '/customer' } },
        receiver: { type: 'HTTP', config: { system: 'S4', url: 'https://example.com/s4', authentication: 'None' } },
        components: [
            { id: 'setType', type: 'ContentModifier', config: { name: 'Set Type', body: 'x', bodyType: 'expression' } },
            {
                id: 'callCap',
                type: 'HttpCall',
                config: { name: 'Request Reply 1', system: 'CAP', url: 'https://example.com/cap', method: 'POST', authentication: 'None' }
            },
            { id: 'finish', type: 'ContentModifier', config: { name: 'Finish', body: 'y', bodyType: 'expression' } }
        ],
        connections: [
            { from: 'sender', to: 'setType' },
            { from: 'setType', to: 'callCap' },
            { from: 'callCap', to: 'finish' },
            { from: 'finish', to: 'receiver' }
        ]
    } as IFlowJson;
}

// ---------------------------------------------------------------------------
// Helpers: read a compiled ZIP and inspect the .iflw with an independent DOM walk
// ---------------------------------------------------------------------------

interface Box { x: number; y: number; w: number; h: number; }

function iflwOf(zip: Buffer): string {
    const entry = new AdmZip(zip).getEntries().find(e => e.entryName.toLowerCase().endsWith('.iflw'));
    if (!entry) throw new Error('ZIP has no .iflw');
    return entry.getData().toString('utf8');
}

function nonIflwEntries(zip: Buffer): Map<string, string> {
    const map = new Map<string, string>();
    for (const e of new AdmZip(zip).getEntries()) {
        if (e.isDirectory || e.entryName.toLowerCase().endsWith('.iflw')) continue;
        map.set(e.entryName, e.getData().toString('base64'));
    }
    return map;
}

function parse(xml: string): any {
    return new DOMParser().parseFromString(xml, 'text/xml');
}

function children(el: any, localName?: string): any[] {
    const out: any[] = [];
    for (let i = 0; i < el.childNodes.length; i++) {
        const n = el.childNodes[i];
        if (n.nodeType === 1 && (!localName || n.localName === localName)) out.push(n);
    }
    return out;
}

function descendants(el: any, localName: string): any[] {
    const out: any[] = [];
    const walk = (node: any): void => {
        for (const c of children(node)) {
            if (c.localName === localName) out.push(c);
            walk(c);
        }
    };
    walk(el);
    return out;
}

function boundsOf(shape: any): Box {
    const b = children(shape, 'Bounds')[0];
    return {
        x: Number(b.getAttribute('x')),
        y: Number(b.getAttribute('y')),
        w: Number(b.getAttribute('width')),
        h: Number(b.getAttribute('height'))
    };
}

/** Shapes keyed by the BPMN element id they draw. */
function shapesByBpmnId(doc: any): Map<string, Box> {
    const out = new Map<string, Box>();
    for (const s of descendants(doc.documentElement, 'BPMNShape')) {
        out.set(s.getAttribute('bpmnElement'), boundsOf(s));
    }
    return out;
}

const FLOW_NODE_TAGS = new Set([
    'startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent', 'boundaryEvent',
    'callActivity', 'serviceTask', 'scriptTask', 'task', 'sendTask', 'receiveTask',
    'exclusiveGateway', 'parallelGateway', 'inclusiveGateway', 'eventBasedGateway', 'complexGateway'
]);

function overlaps(a: Box, b: Box): boolean {
    const tol = 0.5;
    return a.x < b.x + b.w - tol && b.x < a.x + a.w - tol && a.y < b.y + b.h - tol && b.y < a.y + a.h - tol;
}

/** Connector geometry: each edge has >= 2 waypoints, starts inside its source and ends inside its target. */
function connectorProblems(doc: any, shapes: Map<string, Box>): string[] {
    const problems: string[] = [];
    const root = doc.documentElement;
    const flows = [...descendants(root, 'sequenceFlow'), ...descendants(root, 'messageFlow')];
    const edges = new Map<string, any>();
    for (const e of descendants(root, 'BPMNEdge')) edges.set(e.getAttribute('bpmnElement'), e);
    for (const f of flows) {
        const id = f.getAttribute('id');
        const edge = edges.get(id);
        if (!edge) { problems.push(`${id}: no BPMNEdge`); continue; }
        const wps = children(edge, 'waypoint').map(w => ({ x: Number(w.getAttribute('x')), y: Number(w.getAttribute('y')) }));
        if (wps.length < 2) { problems.push(`${id}: fewer than 2 waypoints`); continue; }
        const src = shapes.get(f.getAttribute('sourceRef'));
        const tgt = shapes.get(f.getAttribute('targetRef'));
        if (!src || !tgt) { problems.push(`${id}: endpoint has no shape`); continue; }
        const inside = (p: { x: number; y: number }, b: Box): boolean =>
            p.x >= b.x - 1 && p.x <= b.x + b.w + 1 && p.y >= b.y - 1 && p.y <= b.y + b.h + 1;
        if (!inside(wps[0], src)) problems.push(`${id}: start not on source`);
        if (!inside(wps[wps.length - 1], tgt)) problems.push(`${id}: end not on target`);
    }
    return problems;
}

/** Every flow node is inside its own process/subprocess and no two of them overlap. */
function overlapProblems(doc: any, shapes: Map<string, Box>): string[] {
    const problems: string[] = [];
    const containers = [...descendants(doc.documentElement, 'process'), ...descendants(doc.documentElement, 'subProcess')];
    for (const c of containers) {
        const ids = children(c).filter(n => FLOW_NODE_TAGS.has(n.localName)).map(n => n.getAttribute('id'));
        const boxes = ids.map(id => ({ id, box: shapes.get(id) })).filter(b => b.box) as { id: string; box: Box }[];
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                if (overlaps(boxes[i].box, boxes[j].box)) problems.push(`${boxes[i].id} overlaps ${boxes[j].id}`);
            }
        }
    }
    return problems;
}

/**
 * Remove geometry and normalize whitespace so two .iflw files can be compared semantically.
 * `normalizeIds` also masks the Date.now() suffix the generator puts in some generated ids
 * (e.g. FormalExpression_SequenceFlow_5_<timestamp>), which differs between two separate builds.
 */
function semanticText(xml: string, normalizeIds = false): string {
    const doc = parse(xml);
    for (const el of [...descendants(doc.documentElement, 'Bounds'), ...descendants(doc.documentElement, 'waypoint')]) {
        el.parentNode.removeChild(el);
    }
    const text = new XMLSerializer().serializeToString(doc).replace(/>\s+</g, '><');
    return normalizeIds ? text.replace(/_\d{10,}/g, '_#') : text;
}

/** The pool (Integration Process participant) and every receiver participant. */
function poolAndReceivers(doc: any, shapes: Map<string, Box>): { pool: Box; receivers: Box[] } {
    const participants = descendants(doc.documentElement, 'participant');
    const pool = participants.find(p => p.getAttribute('processRef'));
    const receivers = participants.filter(p => !p.getAttribute('processRef') && p.getAttribute('ifl:type') !== 'EndpointSender');
    return {
        pool: shapes.get(pool.getAttribute('id'))!,
        receivers: receivers.map(p => shapes.get(p.getAttribute('id'))!)
    };
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
    console.log('[1] Defaults: receivers above the process, receiverGap 50');
    assert(DEFAULT_LAYOUT_SETTINGS.receiverPlacement === 'above', "default receiverPlacement is 'above'");
    assert(DEFAULT_LAYOUT_SETTINGS.receiverGap === 50, 'default receiverGap is 50');

    const flows: [string, () => IFlowJson][] = [['router', routerFlow], ['request-reply', requestReplyFlow]];
    for (const [label, build] of flows) {
        console.log(`\n[2] ${label}: compiled ZIP is already arranged`);
        const arranged = await compileToZipWithReport(fromJson(build()));
        const plain = await compileToZip(fromJson(build()), { layout: false });

        assert(arranged.layout !== null && arranged.layout.iflows.length === 1, 'report lists one .iflw');
        assert(arranged.layout?.iflows[0].status === 'arranged', `layout status is 'arranged' (got ${arranged.layout?.iflows[0].status})`);
        assert((arranged.layout?.warnings.length ?? -1) === 0, 'no layout warnings');

        const arrangedXml = iflwOf(arranged.zip);
        const plainXml = iflwOf(plain);
        assert(arrangedXml !== plainXml, 'arranged .iflw geometry differs from the generator output');

        const doc = parse(arrangedXml);
        const shapes = shapesByBpmnId(doc);
        const { pool, receivers } = poolAndReceivers(doc, shapes);

        assert(receivers.length > 0, 'flow has at least one receiver');
        const aboveOk = receivers.every(r => r.y + r.h <= pool.y - 49.5);
        assert(aboveOk, 'every receiver is above the Integration Process');
        assert(receivers.some(r => Math.abs(pool.y - (r.y + r.h) - 50) < 0.5), 'top receiver is exactly receiverGap (50) above the process');

        const overlapList = overlapProblems(doc, shapes);
        assert(overlapList.length === 0, `zero overlapping steps${overlapList.length ? ': ' + overlapList.join('; ') : ''}`);

        const inPool = [...descendants(doc.documentElement, 'process')]
            .flatMap(p => children(p).filter(n => FLOW_NODE_TAGS.has(n.localName)))
            .map(n => shapes.get(n.getAttribute('id')))
            .filter(Boolean) as Box[];
        const stepsInside = inPool.every(b => b.x >= pool.x && b.y >= pool.y && b.x + b.w <= pool.x + pool.w && b.y + b.h <= pool.y + pool.h);
        assert(stepsInside, 'every step lies inside the Integration Process');

        const connectors = connectorProblems(doc, shapes);
        assert(connectors.length === 0, `every connector is connected${connectors.length ? ': ' + connectors.join('; ') : ''}`);

        const sameBuild = arrangeIflwXml(plainXml).xml;
        assert(semanticText(sameBuild) === semanticText(plainXml), 'semantic BPMN preserved: arranging one build changes only dc:Bounds / di:waypoint');
        // The generator numbers some ids with a process-wide counter, so two separate builds are
        // not byte-comparable. Compare one build against its own arrangement instead.
        const viaZip = arrangeIflowZip(plain);
        assert(semanticText(iflwOf(viaZip.zipBuffer)) === semanticText(plainXml), 'arranging a built ZIP keeps its semantic BPMN exactly');
        assert(viaZip.iflows[0].status === 'arranged', 'arrangeIflowZip arranges the built ZIP');

        // Exact, same build: arranging the generator ZIP must not touch any other entry.
        const sameBuildPlain = nonIflwEntries(plain);
        const sameBuildArranged = nonIflwEntries(arrangeIflowZip(plain).zipBuffer);
        const exact = sameBuildPlain.size === sameBuildArranged.size &&
            [...sameBuildPlain.keys()].every(k => sameBuildPlain.get(k) === sameBuildArranged.get(k));
        assert(exact, `non-.iflw entries preserved verbatim (${sameBuildPlain.size} entries, same build)`);

        // Across two builds: same entry names; .prop files carry a generation timestamp, so they are skipped.
        const stable = (m: Map<string, string>): Map<string, string> =>
            new Map([...m].filter(([k]) => !k.endsWith('.prop')));
        const crossPlain = stable(nonIflwEntries(plain));
        const crossArranged = stable(nonIflwEntries(arranged.zip));
        const sameNames = [...nonIflwEntries(plain).keys()].sort().join('|') === [...nonIflwEntries(arranged.zip).keys()].sort().join('|');
        const sameBytes = [...crossPlain.keys()].every(k => crossPlain.get(k) === crossArranged.get(k));
        assert(sameNames && sameBytes, 'compiled ZIP has the same entries as the generator ZIP (non-.prop bytes identical)');

        assert(/\r\n/.test(arrangedXml) && arrangedXml.startsWith('<?xml'), 'CRLF line endings and XML declaration preserved');

        console.log(`\n[3] ${label}: determinism and idempotence`);
        const again = arrangeIflwXml(plainXml, {}, 'again');
        assert(again.xml === arrangeIflwXml(plainXml, {}, 'again').xml, 'same input gives the same output');
        assert(!arrangeIflwXml(arrangedXml).changed, 'arranging an already arranged .iflw changes nothing');

        console.log(`\n[4] ${label}: settings`);
        const rightXml = iflwOf((await compileToZip(fromJson(build()), { layout: { receiverPlacement: 'right' } })));
        const rightDoc = parse(rightXml);
        const rightShapes = shapesByBpmnId(rightDoc);
        const rightPool = poolAndReceivers(rightDoc, rightShapes);
        assert(rightPool.receivers.every(r => r.x >= rightPool.pool.x + rightPool.pool.w - 0.5), "receiverPlacement 'right' puts receivers to the right");
        const noLayoutXml = iflwOf(await compileToZip(fromJson(build()), { layout: false }));
        const noLayoutDoc = parse(noLayoutXml);
        const noLayoutPool = poolAndReceivers(noLayoutDoc, shapesByBpmnId(noLayoutDoc));
        const generatorShapes = shapesByBpmnId(parse(plainXml));
        const generatorPool = poolAndReceivers(parse(plainXml), generatorShapes);
        assert(JSON.stringify(noLayoutPool.receivers) === JSON.stringify(generatorPool.receivers) && JSON.stringify(noLayoutPool.pool) === JSON.stringify(generatorPool.pool),
            'layout:false keeps the generator coordinates exactly');
        assert(JSON.stringify(noLayoutPool.receivers) !== JSON.stringify(rightPool.receivers) || noLayoutPool.receivers.length === 0,
            'layout:false output differs from the arranged output');
    }

    console.log('\n[5] Compile-to-.iflw path is arranged too');
    const iflwArranged = (await compile(fromJson(routerFlow()))).toString('utf8');
    const iflwPlain = (await compile(fromJson(routerFlow()), { layout: false })).toString('utf8');
    assert(iflwArranged !== iflwPlain, 'compile() output is arranged by default');
    assert(semanticText(arrangeIflwXml(iflwPlain).xml) === semanticText(iflwPlain), 'compile() arrangement keeps semantic BPMN exactly');

    console.log('\n[6] Safety: unsupported diagrams are returned unchanged with a warning');
    const base = iflwOf(await compileToZip(fromJson(routerFlow()), { layout: false }));
    const baseDoc = parse(base);
    const [stepA, stepB] = children(descendants(baseDoc.documentElement, 'process')[0]).filter(n => n.localName === 'callActivity').map(n => n.getAttribute('id'));
    const looped = base
        .replace('</bpmn2:process>',
            `<bpmn2:sequenceFlow id="SequenceFlow_loopAB" sourceRef="${stepA}" targetRef="${stepB}"/>` +
            `<bpmn2:sequenceFlow id="SequenceFlow_loopBA" sourceRef="${stepB}" targetRef="${stepA}"/></bpmn2:process>`)
        .replace('</bpmndi:BPMNPlane>',
            `<bpmndi:BPMNEdge id="BPMNEdge_loopAB" bpmnElement="SequenceFlow_loopAB"><di:waypoint x="1" y="1"/><di:waypoint x="2" y="2"/></bpmndi:BPMNEdge>` +
            `<bpmndi:BPMNEdge id="BPMNEdge_loopBA" bpmnElement="SequenceFlow_loopBA"><di:waypoint x="1" y="1"/><di:waypoint x="2" y="2"/></bpmndi:BPMNEdge></bpmndi:BPMNPlane>`);
    const loopResult = arrangeIflwXml(looped, {}, 'looped');
    assert(loopResult.report.status === 'skipped', 'routing loop: layout skipped');
    assert(loopResult.xml === looped && !loopResult.changed, 'routing loop: original XML returned byte-for-byte');
    assert(/loop/i.test(loopResult.report.reason || ''), `routing loop: reason mentions the loop (${loopResult.report.reason})`);
    assert(loopResult.report.warnings.length === 1, 'routing loop: one warning recorded');

    const broken = arrangeIflwXml('<bpmn2:definitions xmlns:bpmn2="x"', {}, 'broken');
    assert(broken.report.status === 'skipped' && broken.xml === '<bpmn2:definitions xmlns:bpmn2="x"', 'malformed XML: returned unchanged, no throw');

    const notBpmn = arrangeIflwXml('<root/>', {}, 'notbpmn');
    assert(notBpmn.report.status === 'skipped' && !notBpmn.changed, 'non-BPMN XML: returned unchanged');

    const emptyZip = new AdmZip();
    emptyZip.addFile('readme.txt', Buffer.from('no flow here'));
    const noIflwBuffer = emptyZip.toBuffer();
    const noIflw = arrangeIflowZip(noIflwBuffer);
    assert(noIflw.zipBuffer === noIflwBuffer && !noIflw.changed && noIflw.warnings.length === 1, 'ZIP without .iflw: returned unchanged with a warning');

    const garbage = Buffer.from('not a zip at all');
    const corrupt = arrangeIflowZip(garbage);
    assert(corrupt.zipBuffer === garbage && !corrupt.changed && corrupt.warnings.length === 1, 'corrupt ZIP: returned unchanged with a warning');

    console.log('\n[7] Invalid settings are a caller error and throw');
    let threw = false;
    try { normalizeSettings({ minWidth: 200, maxWidth: 100 }); } catch { threw = true; }
    assert(threw, 'maxWidth < minWidth throws');
    threw = false;
    try { arrangeIflwXml(base, { minWidth: 200, maxWidth: 100 }); } catch { threw = true; }
    assert(threw, 'arrangeIflwXml rejects the same contradictory settings');
    assert(normalizeSettings({ receiverPlacement: 'sideways' as any }).receiverPlacement === 'above', 'unknown receiverPlacement falls back to the default');
    assert(normalizeSettings({ receiverGap: 9999 }).receiverGap === 400, 'numeric settings are clamped to their range');

    console.log(`\n${failures === 0 ? 'ALL TESTS PASSED' : `${failures} FAILURE(S)`}`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
