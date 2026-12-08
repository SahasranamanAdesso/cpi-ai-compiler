/**
 * BPMN2 `.iflw` <-> layout model adapter for the iFlow auto-arranger.
 *
 * Port of cpi-ai-viewer `src/engine/bpmn-adapter.js`
 * (https://github.com/david10ten/cpi-ai-viewer), minus its UI preview snapshot.
 *
 * `parseIflwToModel` reads the BPMN collaboration/process/diagram into the symbol model
 * consumed by iflow-arranger-engine.ts. `applyArrangedToText` writes ONLY the new
 * `dc:Bounds` (shapes, incl. BPMNLabel bounds) and `di:waypoint` (edges) values back into
 * the ORIGINAL text, so every other byte of the .iflw stays exactly as generated.
 */

import { DOMParser } from '@xmldom/xmldom';

// xmldom's TypeScript DOM types make every getAttribute() nullable. The adapter walks the
// document by localName, so it uses plain `any` nodes (same policy as the layout engine).
type Element = any;
type Document = any;

const DI_NAMESPACE = 'http://www.omg.org/spec/DD/20100524/DI';

const ACTIVITY_TAGS = new Set([
    'callActivity',
    'serviceTask',
    'scriptTask',
    'task',
    'sendTask',
    'receiveTask',
    'userTask',
    'manualTask',
    'businessRuleTask'
]);

const GATEWAY_TAGS = new Set([
    'exclusiveGateway',
    'parallelGateway',
    'inclusiveGateway',
    'eventBasedGateway',
    'complexGateway'
]);

const EVENT_TAGS = new Set([
    'startEvent',
    'endEvent',
    'intermediateCatchEvent',
    'intermediateThrowEvent',
    'boundaryEvent'
]);

function childElements(el: Element | null | undefined, localName?: string): Element[] {
    const out: Element[] = [];
    if (!el || !el.childNodes) return out;
    for (let i = 0; i < el.childNodes.length; i++) {
        const n = el.childNodes[i] as Element;
        if (n.nodeType === 1 && (!localName || n.localName === localName)) out.push(n);
    }
    return out;
}

function firstChild(el: Element | null | undefined, localName: string): Element | null {
    if (!el || !el.childNodes) return null;
    for (let i = 0; i < el.childNodes.length; i++) {
        const n = el.childNodes[i] as Element;
        if (n.nodeType === 1 && n.localName === localName) return n;
    }
    return null;
}

function getAttrLocal(el: Element, name: string): string {
    if (!el) return '';
    if (el.hasAttribute(name)) return el.getAttribute(name);
    if (el.attributes) {
        for (let i = 0; i < el.attributes.length; i++) {
            const a = el.attributes[i];
            if (a.localName === name || a.name === name) return a.value;
        }
    }
    return '';
}

function readIflProperties(el: Element): Record<string, string> {
    const props: Record<string, string> = {};
    const ext = firstChild(el, 'extensionElements');
    if (!ext) return props;
    for (const prop of childElements(ext, 'property')) {
        const keyEl = firstChild(prop, 'key');
        const valEl = firstChild(prop, 'value');
        const key = keyEl ? String(keyEl.textContent || '').trim() : '';
        const val = valEl ? String(valEl.textContent || '').trim() : '';
        if (key) props[key] = val;
    }
    return props;
}

/** Bounds/coordinates are written with at most two decimals; whole numbers keep a ".0" like SAP exports. */
export function formatCoord(n: number): string {
    const rounded = Math.round(Number(n) * 100) / 100;
    return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
}

function parsePoints(str: unknown): number[][] {
    return String(str || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(p => p.split(',').map(Number));
}

export interface ParsedIflw {
    doc: Document;
    model: { contents: Record<string, any> };
    lookup: Record<string, any>;
    elementMeta: Map<string, any>;
    flowMeta: Map<string, any>;
    participants: Map<string, any>;
    shapeDomById: Map<string, Element>;
    edgeDomById: Map<string, Element>;
    originalShapeBounds: Map<string, { x: number; y: number; width: number; height: number }>;
}

/**
 * Parses an `.iflw` into the arranger model. Throws when the document is not a BPMN2
 * definitions document with a diagram plane (the caller turns this into "skip layout").
 */
export function parseIflwToModel(xmlText: string): ParsedIflw {
    const parser = new DOMParser({
        onError: (level: string, msg: string) => {
            if (level === 'error' || level === 'fatalError') {
                throw new Error('Invalid XML in .iflw: ' + msg);
            }
        }
    });
    const doc = parser.parseFromString(xmlText, 'text/xml') as Document;
    const root = doc.documentElement;
    if (!root || root.localName !== 'definitions') {
        throw new Error('Not a valid BPMN2 .iflw file (missing <bpmn2:definitions>).');
    }

    const contents: Record<string, any> = {};
    const lookup: Record<string, any> = {};
    const participants = new Map<string, any>();
    const processes = new Map<string, any>();
    const elementMeta = new Map<string, any>();
    const flowMeta = new Map<string, any>();
    const sequenceFlows: any[] = [];
    const messageFlows: any[] = [];

    for (const collab of childElements(root, 'collaboration')) {
        for (const part of childElements(collab, 'participant')) {
            const id = part.getAttribute('id');
            if (!id) continue;
            const name = part.getAttribute('name') || id;
            const processRef = part.getAttribute('processRef') || '';
            const iflType = getAttrLocal(part, 'type');
            participants.set(id, { id, name, processRef, iflType });
        }
        for (const mf of childElements(collab, 'messageFlow')) {
            const id = mf.getAttribute('id');
            if (!id) continue;
            const props = readIflProperties(mf);
            flowMeta.set(id, { id, tag: 'messageFlow', props });
            messageFlows.push({
                id,
                name: mf.getAttribute('name') || '',
                sourceRef: mf.getAttribute('sourceRef') || '',
                targetRef: mf.getAttribute('targetRef') || ''
            });
        }
    }

    for (const proc of childElements(root, 'process')) {
        const procId = proc.getAttribute('id');
        if (!procId) continue;
        const procInfo: any = {
            id: procId,
            name: proc.getAttribute('name') || procId,
            nodeIds: [] as string[],
            subProcesses: [] as any[]
        };
        processes.set(procId, procInfo);

        const registerFlowNode = (el: Element, subId: string | null = null): void => {
            const id = el.getAttribute('id');
            if (!id) return;
            const props = readIflProperties(el);
            const name = el.getAttribute('name') || '';
            elementMeta.set(id, {
                id,
                tag: el.localName,
                name,
                props,
                processId: procId,
                subProcessId: subId
            });
            if (subId) {
                const sub = procInfo.subProcesses.find((s: any) => s.id === subId);
                if (sub) sub.nodeIds.push(id);
            } else {
                procInfo.nodeIds.push(id);
            }
        };

        for (const child of childElements(proc)) {
            const tag = child.localName;
            if (ACTIVITY_TAGS.has(tag) || GATEWAY_TAGS.has(tag) || EVENT_TAGS.has(tag)) {
                registerFlowNode(child, null);
            } else if (tag === 'subProcess' || tag === 'transaction' || tag === 'adHocSubProcess') {
                const subId = child.getAttribute('id');
                if (!subId) continue;
                const subProps = readIflProperties(child);
                const subInfo = {
                    id: subId,
                    name: child.getAttribute('name') || 'Exception Subprocess',
                    props: subProps,
                    triggeredByEvent: child.getAttribute('triggeredByEvent') === 'true',
                    nodeIds: [] as string[]
                };
                procInfo.subProcesses.push(subInfo);
                procInfo.nodeIds.push(subId);
                elementMeta.set(subId, {
                    id: subId,
                    tag,
                    name: subInfo.name,
                    props: subProps,
                    processId: procId,
                    subProcessId: null,
                    isSubProcess: true
                });
                for (const subChild of childElements(child)) {
                    const stag = subChild.localName;
                    if (ACTIVITY_TAGS.has(stag) || GATEWAY_TAGS.has(stag) || EVENT_TAGS.has(stag)) {
                        registerFlowNode(subChild, subId);
                    } else if (stag === 'sequenceFlow') {
                        sequenceFlows.push({
                            id: subChild.getAttribute('id'),
                            name: subChild.getAttribute('name') || '',
                            sourceRef: subChild.getAttribute('sourceRef') || '',
                            targetRef: subChild.getAttribute('targetRef') || ''
                        });
                    }
                }
            } else if (tag === 'sequenceFlow') {
                sequenceFlows.push({
                    id: child.getAttribute('id'),
                    name: child.getAttribute('name') || '',
                    sourceRef: child.getAttribute('sourceRef') || '',
                    targetRef: child.getAttribute('targetRef') || ''
                });
            }
        }
    }

    const diagram = firstChild(root, 'BPMNDiagram');
    const plane = firstChild(diagram, 'BPMNPlane');
    if (!plane) {
        throw new Error('Missing <bpmndi:BPMNPlane> in .iflw diagram.');
    }

    const shapeByBpmn = new Map<string, string>();
    const shapeDomById = new Map<string, Element>();
    const edgeDomById = new Map<string, Element>();
    const originalShapeBounds = new Map<string, { x: number; y: number; width: number; height: number }>();
    const originalEdgeWaypoints = new Map<string, number[][]>();

    for (const shapeEl of childElements(plane, 'BPMNShape')) {
        const id = shapeEl.getAttribute('id');
        const bpmnEl = shapeEl.getAttribute('bpmnElement');
        if (!id || !bpmnEl) continue;
        const boundsEl = firstChild(shapeEl, 'Bounds');
        const x = boundsEl ? Number(boundsEl.getAttribute('x') || 0) : 0;
        const y = boundsEl ? Number(boundsEl.getAttribute('y') || 0) : 0;
        const width = boundsEl ? Number(boundsEl.getAttribute('width') || 100) : 100;
        const height = boundsEl ? Number(boundsEl.getAttribute('height') || 60) : 60;
        shapeByBpmn.set(bpmnEl, id);
        shapeDomById.set(id, shapeEl);
        originalShapeBounds.set(id, { x, y, width, height });
    }

    for (const edgeEl of childElements(plane, 'BPMNEdge')) {
        const id = edgeEl.getAttribute('id');
        const bpmnEl = edgeEl.getAttribute('bpmnElement');
        if (!id || !bpmnEl) continue;
        edgeDomById.set(id, edgeEl);
        const wps = childElements(edgeEl, 'waypoint').map(wp => [
            Number(wp.getAttribute('x') || 0),
            Number(wp.getAttribute('y') || 0)
        ]);
        originalEdgeWaypoints.set(id, wps);
    }

    let poolIndex = 0;
    for (const [partId, part] of participants) {
        const shapeId = shapeByBpmn.get(partId);
        if (!shapeId) continue;
        const bounds = originalShapeBounds.get(shapeId)!;
        const isPool = Boolean(part.processRef && processes.has(part.processRef)) ||
            part.iflType === 'IntegrationProcess' ||
            part.iflType === 'LocalIntegrationProcess';

        const objId = partId;
        if (isPool) {
            const flavor = part.iflType === 'LocalIntegrationProcess'
                ? 'LocalIntegrationProcess'
                : part.iflType === 'IntegrationProcess'
                    ? 'Process'
                    : (poolIndex === 0 ? 'Process' : 'LocalIntegrationProcess');
            poolIndex++;
            contents[objId] = {
                id: objId,
                name: part.name,
                process: part.processRef,
                customData: { type: 'Pool', flavor }
            };
            const proc = processes.get(part.processRef);
            const symbols: Record<string, boolean> = {};
            if (proc) {
                for (const nid of proc.nodeIds) {
                    const meta = elementMeta.get(nid);
                    if (meta && !meta.subProcessId) {
                        const childShapeId = shapeByBpmn.get(nid);
                        if (childShapeId) symbols[childShapeId] = true;
                    }
                }
            }
            contents[shapeId] = {
                id: shapeId,
                isShape: true,
                object: objId,
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
                symbols,
                classDefinition: 'sap.bpm.modelling.ui.PoolSymbol'
            };
        } else {
            contents[objId] = {
                id: objId,
                name: part.name,
                customData: { type: 'Participant', flavor: part.iflType || 'Participant' }
            };
            contents[shapeId] = {
                id: shapeId,
                isShape: true,
                object: objId,
                x: bounds.x,
                y: bounds.y,
                width: bounds.width > 0 ? bounds.width : 100,
                height: bounds.height > 0 ? bounds.height : 140,
                classDefinition: 'sap.bpm.modelling.ui.ParticipantSymbol'
            };
        }
    }

    for (const [elemId, meta] of elementMeta) {
        const shapeId = shapeByBpmn.get(elemId);
        if (!shapeId) continue;
        const bounds = originalShapeBounds.get(shapeId)!;
        const objId = elemId;

        if (meta.isSubProcess) {
            const proc = processes.get(meta.processId);
            const sub = proc?.subProcesses.find((s: any) => s.id === elemId);
            const isExSub = sub?.triggeredByEvent ||
                meta.props.activityType === 'ErrorEventSubProcessTemplate' ||
                meta.props.subActivityType === 'ErrorEventSubProcessTemplate' ||
                meta.tag === 'subProcess';
            const symbols: Record<string, boolean> = {};
            if (sub) {
                for (const cid of sub.nodeIds) {
                    const cShapeId = shapeByBpmn.get(cid);
                    if (cShapeId) symbols[cShapeId] = true;
                }
            }
            contents[objId] = {
                id: objId,
                name: meta.name,
                process: meta.processId,
                customData: {
                    type: 'SubProcess',
                    flavor: isExSub ? 'ErrorEventSubProcessTemplate' : 'SubProcess'
                }
            };
            contents[shapeId] = {
                id: shapeId,
                isShape: true,
                object: objId,
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
                symbols,
                classDefinition: 'sap.bpm.modelling.ui.SubProcessSymbol'
            };
            continue;
        }

        let classDefinition = 'sap.bpm.modelling.ui.ActivitySymbol';
        let flavor: string = meta.props.subActivityType || meta.props.activityType || '';

        if (meta.tag === 'endEvent') {
            classDefinition = 'sap.bpm.modelling.ui.EndEventSymbol';
        } else if (meta.tag === 'startEvent') {
            classDefinition = 'sap.bpm.modelling.ui.StartEventSymbol';
        } else if (EVENT_TAGS.has(meta.tag)) {
            classDefinition = 'sap.bpm.modelling.ui.IntermediateEventSymbol';
        } else if (GATEWAY_TAGS.has(meta.tag)) {
            classDefinition = 'sap.bpm.modelling.ui.GatewaySymbol';
        } else if (ACTIVITY_TAGS.has(meta.tag)) {
            classDefinition = 'sap.bpm.modelling.ui.ActivitySymbol';
            const isCall = meta.props.activityType === 'ProcessCallElement' ||
                meta.props.activityType === 'ProcessCall' ||
                meta.props.subActivityType === 'NonLoopingProcess' ||
                meta.props.subActivityType === 'LoopingProcess' ||
                /ProcessCall/i.test(meta.props.cmdVariantUri || '');
            if (isCall) {
                flavor = meta.props.subActivityType === 'LoopingProcess' || meta.props.activityType === 'LoopingProcess'
                    ? 'LoopingProcess'
                    : 'NonLoopingProcess';
                const targetProcId = meta.props.processId || meta.props.calledElement || meta.props.localIntegrationProcess || '';
                if (targetProcId) {
                    lookup[objId] = {
                        propertyIndex: 0,
                        propertyStore: [{ allAttributes: { processId: { value: targetProcId } } }]
                    };
                }
            }
        }

        contents[objId] = {
            id: objId,
            name: meta.name,
            customData: flavor ? { flavor } : {}
        };
        contents[shapeId] = {
            id: shapeId,
            isShape: true,
            object: objId,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            classDefinition
        };
    }

    const registerFlow = (flow: any, flowType: string): void => {
        if (!flow.id) return;
        let edgeEl: Element | null = null;
        for (const [, el] of edgeDomById) {
            if (el.getAttribute('bpmnElement') === flow.id) {
                edgeEl = el;
                break;
            }
        }
        if (!edgeEl) return;
        const edgeId = edgeEl.getAttribute('id');
        const srcAttr = edgeEl.getAttribute('sourceElement');
        const tgtAttr = edgeEl.getAttribute('targetElement');
        const sourceSymbol = (srcAttr && shapeDomById.has(srcAttr)) ? srcAttr : shapeByBpmn.get(flow.sourceRef);
        const targetSymbol = (tgtAttr && shapeDomById.has(tgtAttr)) ? tgtAttr : shapeByBpmn.get(flow.targetRef);
        if (!sourceSymbol || !targetSymbol) return;

        const wps = originalEdgeWaypoints.get(edgeId) || [];
        const objId = flow.id;
        contents[objId] = {
            id: objId,
            name: flow.name,
            classDefinition: 'sap.bpm.modelling.' + flowType
        };
        contents[edgeId] = {
            id: edgeId,
            isEdge: true,
            object: objId,
            sourceSymbol,
            targetSymbol,
            points: wps.map(p => p.join(',')).join(' '),
            classDefinition: 'sap.bpm.modelling.ui.' + flowType + 'Symbol'
        };
    };

    for (const sf of sequenceFlows) registerFlow(sf, 'SequenceFlow');
    for (const mf of messageFlows) registerFlow(mf, 'MessageFlow');

    return {
        doc,
        model: { contents },
        lookup,
        elementMeta,
        flowMeta,
        participants,
        shapeDomById,
        edgeDomById,
        originalShapeBounds
    };
}

const BOUNDS_TAG = /<(?:[\w.-]+:)?Bounds\b[^>]*?\/>/g;
const WAYPOINT_TAG = /<(?:[\w.-]+:)?waypoint\b[^>]*?\/>/g;

interface TextEdit { start: number; end: number; text: string; }

/** Every element with the given localName, in document order (the order their start tags appear in the text). */
function elementsInDocumentOrder(root: Element, localName: string): Element[] {
    const out: Element[] = [];
    const walk = (el: Element): void => {
        for (let i = 0; i < el.childNodes.length; i++) {
            const n = el.childNodes[i] as Element;
            if (n.nodeType !== 1) continue;
            if (n.localName === localName) out.push(n);
            walk(n);
        }
    };
    walk(root);
    return out;
}

function samePoints(a: number[][], b: number[][]): boolean {
    return a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 0.005 && Math.abs(p[1] - b[i][1]) < 0.005);
}

/** Rewrites only the named attributes of one self-closing tag, keeping every other byte of it. */
function replaceAttributes(tag: string, values: Record<string, string>): string {
    let out = tag;
    for (const [name, value] of Object.entries(values)) {
        const re = new RegExp(`(\\s)${name}="[^"]*"`);
        out = re.test(out)
            ? out.replace(re, `$1${name}="${value}"`)
            : out.replace(/\s*\/>$/, ` ${name}="${value}"/>`);
    }
    return out;
}

/**
 * Writes the arranged geometry into the ORIGINAL `.iflw` text.
 *
 * Only the start tags of `dc:Bounds` and the `di:waypoint` runs of edges whose route changed are
 * replaced; every other byte (element order, escaping, empty-element form, line endings, XML
 * declaration) is kept exactly as the generator wrote it. Tags are matched to DOM elements by
 * document order, and the counts must agree, otherwise this throws and the caller keeps the original.
 */
export function applyArrangedToText(xml: string, parsed: ParsedIflw, after: { contents: Record<string, any> }): string {
    const { doc, shapeDomById, edgeDomById, originalShapeBounds } = parsed;
    const next = after.contents;
    const root = doc.documentElement;

    // ---- dc:Bounds: new attribute values per DOM element (shapes, pool/participant, and labels).
    const boundsEdits = new Map<Element, Record<string, string>>();
    const setBounds = (el: Element | null, values: Record<string, number>): void => {
        if (!el) return;
        const changes: Record<string, string> = {};
        for (const [k, v] of Object.entries(values)) {
            const old = Number(el.getAttribute(k) || 0);
            if (!(Math.abs(old - v) < 0.005)) changes[k] = formatCoord(v);
        }
        if (Object.keys(changes).length) boundsEdits.set(el, changes);
    };

    for (const [shapeId, shapeEl] of shapeDomById) {
        const item = next[shapeId];
        if (!item || !Number.isFinite(item.x)) continue;
        setBounds(firstChild(shapeEl, 'Bounds'), { x: item.x, y: item.y, width: item.width, height: item.height });
        const labelBounds = firstChild(firstChild(shapeEl, 'BPMNLabel'), 'Bounds');
        const orig = originalShapeBounds.get(shapeId);
        if (labelBounds && orig) {
            const dx = item.x - orig.x;
            const dy = item.y - orig.y;
            setBounds(labelBounds, {
                x: Number(labelBounds.getAttribute('x') || 0) + dx,
                y: Number(labelBounds.getAttribute('y') || 0) + dy
            });
        }
    }

    // ---- di:waypoint: replace the whole waypoint run of each edge whose route changed.
    const edgeEdits: TextEdit[] = [];
    const wpDom = elementsInDocumentOrder(root, 'waypoint');
    const wpTokens = [...xml.matchAll(WAYPOINT_TAG)];
    if (wpTokens.length !== wpDom.length) {
        throw new Error('Unexpected waypoint markup; layout skipped.');
    }
    const tokenIndexesByEdge = new Map<Element, number[]>();
    wpDom.forEach((wp, i) => {
        const parent = wp.parentNode as Element;
        if (!tokenIndexesByEdge.has(parent)) tokenIndexesByEdge.set(parent, []);
        tokenIndexesByEdge.get(parent)!.push(i);
    });

    for (const [edgeId, edgeEl] of edgeDomById) {
        const item = next[edgeId];
        if (!item || !item.points) continue;
        const pts = parsePoints(item.points);
        if (!pts.length) continue;
        const oldPts = childElements(edgeEl, 'waypoint').map(wp => [
            Number(wp.getAttribute('x') || 0),
            Number(wp.getAttribute('y') || 0)
        ]);
        if (samePoints(oldPts, pts)) continue;

        const idx = tokenIndexesByEdge.get(edgeEl) ?? [];
        if (idx.length < 2) throw new Error(`Edge ${edgeId} has no waypoint run to rewrite; layout skipped.`);
        const first = wpTokens[idx[0]];
        const second = wpTokens[idx[1]];
        const last = wpTokens[idx[idx.length - 1]];
        const sample = first[0];
        const prefix = /^<((?:[\w.-]+:)?)waypoint/.exec(sample)![1];
        const xsi = /\sxsi:type="[^"]*"/.exec(sample)?.[0] ?? '';
        const between = xml.slice(first.index! + sample.length, second.index!);
        const sep = /^\s*$/.test(between) ? between : '';

        // Edge label: re-centre it on the new route, only for edges that actually moved.
        const labelBounds = firstChild(firstChild(edgeEl, 'BPMNLabel'), 'Bounds');
        if (labelBounds && pts.length >= 2) {
            const lw = Number(labelBounds.getAttribute('width') || 80);
            const lh = Number(labelBounds.getAttribute('height') || 20);
            const midIdx = Math.floor((pts.length - 1) / 2);
            const mx = (pts[midIdx][0] + pts[midIdx + 1][0]) / 2;
            const my = (pts[midIdx][1] + pts[midIdx + 1][1]) / 2;
            setBounds(labelBounds, { x: mx - lw / 2, y: my - lh - 6 });
        }

        edgeEdits.push({
            start: first.index!,
            end: last.index! + last[0].length,
            text: pts
                .map(([x, y]) => `<${prefix}waypoint${xsi} x="${formatCoord(x)}" y="${formatCoord(y)}"/>`)
                .join(sep)
        });
    }

    // ---- dc:Bounds tokens (matched by document order).
    const boundsDom = elementsInDocumentOrder(root, 'Bounds');
    const boundsTokens = [...xml.matchAll(BOUNDS_TAG)];
    if (boundsTokens.length !== boundsDom.length) {
        throw new Error('Unexpected dc:Bounds markup; layout skipped.');
    }
    const edits: TextEdit[] = [...edgeEdits];
    boundsDom.forEach((el, i) => {
        const changes = boundsEdits.get(el);
        if (!changes) return;
        const tok = boundsTokens[i];
        edits.push({ start: tok.index!, end: tok.index! + tok[0].length, text: replaceAttributes(tok[0], changes) });
    });

    // ---- Apply back-to-front so earlier offsets stay valid; overlapping edits are a bug.
    edits.sort((a, b) => b.start - a.start);
    let out = xml;
    let previousStart = Infinity;
    for (const e of edits) {
        if (e.end > previousStart) throw new Error('Overlapping geometry edits; layout skipped.');
        out = out.slice(0, e.start) + e.text + out.slice(e.end);
        previousStart = e.start;
    }
    return out;
}
