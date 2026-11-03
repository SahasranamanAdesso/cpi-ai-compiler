/**
 * Regression test - "CustomerMasterCreateS4" (Postman -> CAP via Request Reply)
 *
 * Evidence source: CustomerMasterCAP.zip, a real SAP Integration Suite
 * export, stored unzipped at reference/sap-exports/customer-master-cap/.
 * Flow: HTTPS Sender (system "Postman", /postmantocap) -> Content Modifier 1
 * (header Content-Type = application/json) -> Request Reply 1 (HTTP
 * Receiver 1.22.0 to the CAP OData V4 Employees entity set, POST, Basic
 * auth, credential CAP_Employee) -> End (NO End-event receiver channel).
 * The export also packages script/ValidateCustomer.groovy, which no step
 * references.
 *
 * Asserts the compiler reproduces that export from AI-style JSON:
 *   1. fromJson() -> validate() -> compileToZip() succeeds.
 *   2. Same ZIP entry list as the export.
 *   3. .project, MANIFEST.MF, parameters.propdef and the Groovy script are
 *      identical (ignoring the CRLF/LF difference and XML whitespace);
 *      metainfo.prop/parameters.prop are identical except the timestamp
 *      comment SAP writes on every export.
 *   4. The .iflw is semantically identical: every participant, process
 *      node and messageFlow carries exactly the same ifl:property set
 *      (key AND value) as the export, and the sequence-flow graph is the
 *      same. Element IDs (SAP assigns e.g. "CallActivity_35730" from an
 *      editor-wide counter) and diagram coordinates are not compared.
 *
 * Not checkable offline: acceptance by a live SAP tenant.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fromJson, validate, compileToZip, getCapabilities, IFlowJson } from './src/index';
import { listZipEntries, readZipEntry } from './scripts/inspectZip';

const REFERENCE_DIR = path.join(__dirname, '..', '..', 'reference', 'sap-exports', 'customer-master-cap');
const IFLW_PATH = 'src/main/resources/scenarioflows/integrationflow/CustomerMasterCreateS4.iflw';

let failures = 0;

function assert(condition: boolean, message: string): void {
    if (condition) {
        console.log(`  PASS: ${message}`);
    } else {
        console.error(`  FAIL: ${message}`);
        failures++;
    }
}

function readReference(relPath: string): string {
    return fs.readFileSync(path.join(REFERENCE_DIR, relPath), 'utf-8');
}

function listReference(dir: string, prefix = ''): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        return entry.isDirectory() ? listReference(path.join(dir, entry.name), rel) : [rel];
    });
}

/** Line-ending and inter-tag whitespace insensitive. */
function normalize(text: string): string {
    return text.replace(/\r\n/g, '\n').replace(/>\s+</g, '><').trim();
}

/** Drops SAP's "#<date>" export-timestamp comment line. */
function withoutTimestamp(text: string): string {
    return normalize(text).split('\n').filter(l => !/^#\w{3},? /.test(l)).join('\n');
}

// ---------------------------------------------------------------------------
// Minimal, dependency-free .iflw reader for the semantic comparison
// ---------------------------------------------------------------------------

interface IflwElement { tag: string; attrs: Record<string, string>; props: Record<string, string>; }

function decode(v: string): string {
    return v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function parseAttrs(raw: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const m of raw.matchAll(/([\w:]+)="([^"]*)"/g)) attrs[m[1]] = decode(m[2]);
    return attrs;
}

function parseProps(body: string): Record<string, string> {
    // Only the element's OWN extensionElements (first block), not nested ones.
    const ext = body.match(/<bpmn2:extensionElements>([\s\S]*?)<\/bpmn2:extensionElements>/);
    const props: Record<string, string> = {};
    if (!ext) return props;
    for (const m of ext[1].matchAll(/<ifl:property>\s*<key>([^<]*)<\/key>\s*(?:<value\/>|<value>([\s\S]*?)<\/value>)\s*<\/ifl:property>/g)) {
        props[decode(m[1])] = decode(m[2] || '');
    }
    return props;
}

function parseElements(xml: string, tag: string): IflwElement[] {
    const out: IflwElement[] = [];
    const re = new RegExp(`<bpmn2:${tag}\\b([^>]*?)(\\/>|>([\\s\\S]*?)<\\/bpmn2:${tag}>)`, 'g');
    for (const m of xml.matchAll(re)) {
        out.push({ tag, attrs: parseAttrs(m[1]), props: parseProps(m[3] || '') });
    }
    return out;
}

/** Keys every element by its type + display name, resolving id references. */
function semanticModel(xml: string): { elements: Map<string, Record<string, string>>; sequence: string[] } {
    const elements = new Map<string, Record<string, string>>();
    const keyById = new Map<string, string>();

    const collaboration = xml.match(/<bpmn2:collaboration\b[^>]*>([\s\S]*?)<bpmn2:participant\b/);
    elements.set('collaboration', parseProps(collaboration ? collaboration[1] : ''));
    const processBlock = xml.match(/<bpmn2:process\b[^>]*>([\s\S]*?)<\/bpmn2:process>/)![1];
    elements.set('process', parseProps(processBlock.split(/<bpmn2:(?:serviceTask|callActivity|startEvent|endEvent)\b/)[0]));

    for (const p of parseElements(xml, 'participant')) {
        const key = `participant[${p.attrs['ifl:type']}] "${p.attrs.name}"`;
        keyById.set(p.attrs.id, key);
        elements.set(key, p.props);
    }
    for (const tag of ['startEvent', 'endEvent', 'callActivity', 'serviceTask']) {
        for (const n of parseElements(processBlock, tag)) {
            const key = `${tag} "${n.attrs.name}"`;
            keyById.set(n.attrs.id, key);
            elements.set(key, n.props);
        }
    }
    for (const f of parseElements(xml, 'messageFlow')) {
        elements.set(`messageFlow "${f.attrs.name}" ${keyById.get(f.attrs.sourceRef)} -> ${keyById.get(f.attrs.targetRef)}`, f.props);
    }
    const sequence = parseElements(processBlock, 'sequenceFlow')
        .map(f => `${keyById.get(f.attrs.sourceRef)} -> ${keyById.get(f.attrs.targetRef)}`)
        .sort();
    return { elements, sequence };
}

// ---------------------------------------------------------------------------
// The AI-style compiler JSON for this scenario
// ---------------------------------------------------------------------------

function buildJson(): IFlowJson {
    return {
        name: 'CustomerMasterCreateS4',
        startEventName: 'Start 1',
        sender: {
            type: 'HTTPS',
            config: { name: 'HTTPS', system: 'Postman', address: '/postmantocap' }
        },
        components: [
            {
                id: 'setContentType',
                type: 'ContentModifier',
                config: {
                    name: 'Content Modifier 1',
                    bodyType: 'constant',
                    headers: [{ name: 'Content-Type', value: 'application/json' }]
                }
            },
            {
                id: 'callCap',
                type: 'HttpCall',
                config: {
                    name: 'Request Reply 1',
                    system: 'CAP',
                    url: 'https://930ef358trial-dev-db-app-srv.cfapps.us10-001.hana.ondemand.com/odata/v4/employee/Employees',
                    method: 'POST',
                    authentication: 'Basic',
                    credentialName: 'CAP_Employee'
                }
            }
        ],
        connections: [
            { from: 'sender', to: 'setContentType' },
            { from: 'setContentType', to: 'callCap' }
        ],
        resources: [
            {
                type: 'groovy',
                name: 'ValidateCustomer.groovy',
                content: readReference('src/main/resources/script/ValidateCustomer.groovy')
            }
        ]
    };
}

async function main(): Promise<void> {
    console.log('[1] Capabilities expose HttpCall + ContentModifier headers');
    const caps = getCapabilities();
    const httpCallCap = caps.components.find(c => c.type === 'HttpCall');
    assert(!!httpCallCap, 'HttpCall is a discoverable component type');
    assert(!!httpCallCap && httpCallCap.requiredProperties.includes('url'), 'HttpCall requires url');
    const cmCap = caps.components.find(c => c.type === 'ContentModifier');
    assert(!!cmCap && 'headers' in cmCap.optionalProperties, 'ContentModifier advertises headers');

    console.log('\n[2] fromJson() -> validate() -> compileToZip()');
    const flow = fromJson(buildJson());
    const validation = validate(flow);
    assert(validation.valid, `validate() is valid (errors: ${JSON.stringify(validation.errors)})`);
    const zip = await compileToZip(flow);
    assert(zip.length > 0, 'ZIP generated');

    console.log('\n[3] ZIP layout matches the SAP export');
    const generatedEntries = listZipEntries(zip).filter(e => !e.endsWith('/')).sort();
    const referenceEntries = listReference(REFERENCE_DIR).sort();
    assert(
        JSON.stringify(generatedEntries) === JSON.stringify(referenceEntries),
        `same entries (expected ${JSON.stringify(referenceEntries)}, got ${JSON.stringify(generatedEntries)})`
    );

    console.log('\n[4] Scaffold files + resources match');
    const read = (entry: string) => readZipEntry(zip, entry).toString('utf-8');
    for (const entry of ['.project', 'META-INF/MANIFEST.MF', 'src/main/resources/parameters.propdef', 'src/main/resources/script/ValidateCustomer.groovy']) {
        assert(normalize(read(entry)) === normalize(readReference(entry)), `${entry} identical`);
    }
    for (const entry of ['metainfo.prop', 'src/main/resources/parameters.prop']) {
        assert(withoutTimestamp(read(entry)) === withoutTimestamp(readReference(entry)), `${entry} identical (excluding export timestamp)`);
    }

    console.log('\n[5] .iflw is semantically identical to the SAP export');
    const expected = semanticModel(readReference(IFLW_PATH));
    const actual = semanticModel(read(IFLW_PATH));

    for (const key of expected.elements.keys()) {
        assert(actual.elements.has(key), `element present: ${key}`);
    }
    for (const key of actual.elements.keys()) {
        assert(expected.elements.has(key), `no extra element: ${key}`);
    }
    for (const [key, expectedProps] of expected.elements) {
        const actualProps = actual.elements.get(key);
        if (!actualProps) continue;
        const mismatches = [...new Set([...Object.keys(expectedProps), ...Object.keys(actualProps)])]
            .filter(k => expectedProps[k] !== actualProps[k])
            .map(k => `${k}: expected ${JSON.stringify(expectedProps[k])}, got ${JSON.stringify(actualProps[k])}`);
        assert(mismatches.length === 0, `${key} properties identical${mismatches.length ? ' -- ' + mismatches.join('; ') : ''}`);
    }
    assert(
        JSON.stringify(actual.sequence) === JSON.stringify(expected.sequence),
        `sequence flows identical (expected ${JSON.stringify(expected.sequence)}, got ${JSON.stringify(actual.sequence)})`
    );

    console.log('\n[6] Guard rails');
    assert(!/<bpmn2:messageFlow[^>]*sourceRef="EndEvent_2"/.test(read(IFLW_PATH)), 'End event has no receiver messageFlow');
    let threw = false;
    try {
        fromJson({ ...buildJson(), components: [{ id: 'x', type: 'HttpCall', config: { name: 'RR' } }], connections: [] });
    } catch { threw = true; }
    assert(threw, 'HttpCall without url is rejected');
    threw = false;
    try {
        fromJson({ ...buildJson(), components: [{ id: 'x', type: 'HttpCall', config: { url: 'https://x.example', inventedProp: 1 } }], connections: [] });
    } catch { threw = true; }
    assert(threw, 'HttpCall with an unsupported property is rejected');
    const noReceiver = validate(fromJson({ name: 'NoReceiver', sender: { type: 'HTTPS', config: { address: '/x' } }, components: [] }));
    assert(noReceiver.errors.some(e => e.code === 'FL-004'), 'FL-004 still fires when there is no receiver of any kind');

    console.log(`\n${failures === 0 ? 'ALL TESTS PASSED' : `${failures} FAILURE(S)`}`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
