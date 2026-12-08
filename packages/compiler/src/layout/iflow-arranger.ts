/**
 * Auto-arrange entry points for SAP Integration Suite iFlow artifacts.
 *
 * Layout engine ported from cpi-ai-viewer (https://github.com/david10ten/cpi-ai-viewer):
 *   src/engine/iflow-arranger-engine.js, bpmn-adapter.js, zip-arranger.js, text-metrics.js.
 *
 * Safety contract (requirement: never corrupt valid output):
 *   - Layout is only applied when the planner succeeds AND the rewritten XML
 *     (a) re-parses, (b) has the same semantic content as the original once
 *     `dc:Bounds` and `di:waypoint` are ignored, and (c) has finite coordinates.
 *   - Any failure (unsupported diagram, planner refusal such as a routing loop, failed
 *     verification) returns the ORIGINAL bytes untouched and records a warning.
 *   - Invalid settings (e.g. maxWidth < minWidth) are a caller error and throw.
 */

import AdmZip from 'adm-zip';
import * as path from 'path';
import { DOMParser, Element, Document } from '@xmldom/xmldom';
import { LayoutSettings, normalizeSettings, plan } from './iflow-arranger-engine';
import { parseIflwToModel, applyArrangedToText } from './bpmn-adapter';

export type LayoutOptions = Partial<LayoutSettings>;

export interface IflwLayoutReport {
    /** Path of the .iflw inside the ZIP (or the flow name for a bare .iflw). */
    name: string;
    /** 'arranged': coordinates were rewritten. 'unchanged': nothing to move. 'skipped': original kept. */
    status: 'arranged' | 'unchanged' | 'skipped';
    processes: number;
    steps: number;
    namedBranches: number;
    height: number;
    warnings: string[];
    /** Why the layout was skipped (status 'skipped' only). */
    reason?: string;
}

export interface ArrangeIflwResult {
    xml: string;
    changed: boolean;
    report: IflwLayoutReport;
}

export interface ArrangeZipResult {
    zipBuffer: Buffer;
    changed: boolean;
    iflows: IflwLayoutReport[];
    warnings: string[];
}

const BOUNDS_LOCAL = 'Bounds';
const WAYPOINT_LOCAL = 'waypoint';

/** Element names whose attributes are the only things the arranger may rewrite. */
function isGeometryElement(el: Element): boolean {
    return el.localName === BOUNDS_LOCAL || el.localName === WAYPOINT_LOCAL;
}

/**
 * Canonical, order-sensitive description of everything except geometry.
 * Two documents with equal signatures differ only in `dc:Bounds` / `di:waypoint`.
 */
function semanticSignature(el: Element): string {
    if (el.nodeType !== 1) return '';
    const attrs: string[] = [];
    for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        attrs.push(`${a.name}=${a.value}`);
    }
    attrs.sort();
    let out = `<${el.nodeName} ${attrs.join(' ')}>`;
    for (let i = 0; i < el.childNodes.length; i++) {
        const child = el.childNodes[i] as Element;
        if (child.nodeType === 1) {
            if (isGeometryElement(child)) continue;
            out += semanticSignature(child);
        } else if (child.nodeType === 3 || child.nodeType === 4) {
            const text = String(child.nodeValue || '').trim();
            if (text) out += `#${text}`;
        } else if (child.nodeType === 8) {
            out += `<!--${child.nodeValue}-->`;
        }
    }
    return out + `</${el.nodeName}>`;
}

function parseStrict(xml: string): Document {
    const parser = new DOMParser({
        onError: (level: string, msg: string) => {
            if (level === 'error' || level === 'fatalError') throw new Error('Arranged XML is not well-formed: ' + msg);
        }
    });
    return parser.parseFromString(xml, 'text/xml') as Document;
}

/** Throws if the arranged XML is not a faithful re-layout of the original. */
function verifyArrangedXml(original: string, arranged: string): void {
    const before: any = parseStrict(original).documentElement;
    const after: any = parseStrict(arranged).documentElement;
    if (!after || after.localName !== 'definitions') {
        throw new Error('Arranged XML lost its BPMN definitions root.');
    }
    if (semanticSignature(before) !== semanticSignature(after)) {
        throw new Error('Arranged XML changed semantic BPMN content; original kept.');
    }
    const stack: any[] = [after];
    while (stack.length) {
        const el: any = stack.pop()!;
        if (el.localName === BOUNDS_LOCAL) {
            for (const attr of ['x', 'y', 'width', 'height']) {
                if (el.hasAttribute(attr) && !Number.isFinite(Number(el.getAttribute(attr)))) {
                    throw new Error(`Non-finite dc:Bounds ${attr} produced; original kept.`);
                }
            }
        }
        for (let i = 0; i < el.childNodes.length; i++) {
            const child = el.childNodes[i] as Element;
            if (child.nodeType === 1) stack.push(child);
        }
    }
}

/**
 * Re-lays out one `.iflw` document. Only `dc:Bounds` and `di:waypoint` values change.
 * Never throws for layout problems; throws only for invalid settings.
 */
export function arrangeIflwXml(xmlText: string, settings: LayoutOptions = {}, name = 'flow'): ArrangeIflwResult {
    // Invalid configuration is a caller error, not a layout failure: let it propagate.
    const cfg = normalizeSettings(settings);
    try {
        const parsed = parseIflwToModel(xmlText);
        const result = plan(parsed.model, cfg, parsed.lookup, parsed.model.contents);
        const arrangedXml = applyArrangedToText(xmlText, parsed, result.after);
        verifyArrangedXml(xmlText, arrangedXml);
        const changed = arrangedXml !== xmlText;
        return {
            xml: changed ? arrangedXml : xmlText,
            changed,
            report: {
                name,
                status: changed ? 'arranged' : 'unchanged',
                processes: result.report.processes,
                steps: result.report.steps,
                namedBranches: result.report.namedBranches,
                height: result.report.height,
                warnings: result.report.warnings
            }
        };
    } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
            xml: xmlText,
            changed: false,
            report: {
                name,
                status: 'skipped',
                processes: 0,
                steps: 0,
                namedBranches: 0,
                height: 0,
                warnings: [`${name}: auto-arrange skipped, original layout kept (${reason})`],
                reason
            }
        };
    }
}

/**
 * Re-lays out every `.iflw` inside an iFlow ZIP. Non-.iflw entries are copied verbatim
 * (same names, same bytes). When nothing changes the original buffer is returned as-is.
 */
export function arrangeIflowZip(zipBuffer: Buffer, settings: LayoutOptions = {}): ArrangeZipResult {
    const cfg = normalizeSettings(settings);
    let zip: AdmZip;
    try {
        zip = new AdmZip(zipBuffer);
    } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
            zipBuffer,
            changed: false,
            iflows: [],
            warnings: [`ZIP auto-arrange skipped, original archive kept (${reason})`]
        };
    }

    const entries = zip.getEntries().filter(e => !e.isDirectory && e.entryName.toLowerCase().endsWith('.iflw'));
    if (!entries.length) {
        return { zipBuffer, changed: false, iflows: [], warnings: ['No .iflw files found in ZIP; nothing to arrange.'] };
    }

    const iflows: IflwLayoutReport[] = [];
    let changed = false;
    for (const entry of entries) {
        const original = entry.getData().toString('utf8');
        const name = path.posix.basename(entry.entryName, '.iflw');
        const arranged = arrangeIflwXml(original, cfg, name);
        if (arranged.changed) {
            zip.updateFile(entry.entryName, Buffer.from(arranged.xml, 'utf8'));
            changed = true;
        }
        iflows.push({ ...arranged.report, name: entry.entryName });
    }

    return {
        zipBuffer: changed ? zip.toBuffer() : zipBuffer,
        changed,
        iflows,
        warnings: iflows.flatMap(r => r.warnings)
    };
}
