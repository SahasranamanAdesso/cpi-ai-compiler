/**
 * Public API - Compile functions
 *
 * High-level API for compiling IFlow models to SAP .iflw ZIP artifacts
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { IFlow } from '../model/IFlow';
import { BpmnProcessMapper } from '../mapper/BpmnProcessMapper';
import { IflowSerializer } from '../serializer/IflowSerializer';
import { IflowPackager } from '../packager/IflowPackager';
import { collectExternalizedParameters } from '../utils/ExternalizedParameters';
import { arrangeIflwXml, ArrangeZipResult, LayoutOptions } from '../layout/iflow-arranger';

/**
 * Options shared by compile(), compileToZip() and compileToZipWithReport().
 *
 * `layout` controls the automatic iFlow arrangement that runs at the end of every build:
 *   - omitted / `{}`: arrange with defaults (receivers placed above the process, receiverGap 50)
 *   - `{ receiverPlacement: 'right', ... }`: override any LayoutSettings key
 *   - `false`: keep the generator's own coordinates
 */
export interface CompileOptions {
    layout?: LayoutOptions | false;
}

/** Result of compileToZipWithReport(): the ZIP plus the auto-arrange report. */
export interface CompileToZipResult {
    zip: Buffer;
    /** null when `layout: false`. */
    layout: ArrangeZipResult | null;
}

/**
 * Compile an IFlow to BPMN XML string
 *
 * @param flow - IFlow model instance
 * @param options - See CompileOptions (layout arrangement applies to the returned XML)
 * @returns BPMN XML as Buffer
 *
 * @example
 * ```typescript
 * const flow = new IFlow("OrderProcessing");
 * // ... build flow
 * const bpmnXml = await compile(flow);
 * fs.writeFileSync("output.iflw", bpmnXml);
 * ```
 */
export async function compile(flow: IFlow, options: CompileOptions = {}): Promise<Buffer> {
    // Map IFlow to BPMN IR
    const mapper = new BpmnProcessMapper();
    const definitions = mapper.map(flow);

    // Serialize to XML
    const { BpmnWriter } = await import('../writer/BpmnWriter');
    const writer = new BpmnWriter();
    let xml = writer.write(definitions);

    if (options.layout !== false) {
        const arranged = arrangeIflwXml(xml, options.layout ?? {}, flow.name);
        for (const warning of arranged.report.warnings) console.warn(`⚠️  ${warning}`);
        xml = arranged.xml;
    }

    return Buffer.from(xml, 'utf-8');
}

/**
 * Compile an IFlow to complete SAP Integration Flow ZIP package
 *
 * This is the primary API - generates a complete .zip artifact ready for
 * import into SAP Integration Suite. The .iflw inside is auto-arranged
 * (see CompileOptions.layout). Use compileToZipWithReport() to also get the layout report.
 *
 * @param flow - IFlow model instance
 * @param options - See CompileOptions
 * @returns ZIP file as Buffer
 *
 * @example
 * ```typescript
 * const flow = new IFlow("OrderProcessing");
 * const sender = HttpAdapter.sender({address: "/api/orders"});
 * const receiver = HttpAdapter.receiver({url: "https://example.com"});
 * flow.setSender(sender);
 * flow.setReceiver(receiver);
 *
 * const zipBuffer = await compileToZip(flow);
 * fs.writeFileSync("OrderProcessing.zip", zipBuffer);
 * ```
 */
export async function compileToZip(flow: IFlow, options: CompileOptions = {}): Promise<Buffer> {
    return (await compileToZipWithReport(flow, options)).zip;
}

/**
 * Same as compileToZip(), but also returns the auto-arrange report
 * (per-.iflw status, counts, warnings, and the reason when a layout was skipped).
 */
export async function compileToZipWithReport(flow: IFlow, options: CompileOptions = {}): Promise<CompileToZipResult> {
    const flowName = flow.name;
    const tempDir = path.join(os.tmpdir(), `iflow_${Date.now()}`);
    let outputZip: string | undefined;

    try {
        // 1. Map IFlow to BPMN IR
        const mapper = new BpmnProcessMapper();
        const definitions = mapper.map(flow);

        // 2. Serialize to .iflw file
        fs.mkdirSync(tempDir, { recursive: true });
        const serializer = new IflowSerializer();
        serializer.serialize(definitions, tempDir, flowName);

        // 3. Package to ZIP with resources (the packager auto-arranges the .iflw)
        // IMPORTANT: output ZIP must be outside tempDir to avoid nested ZIP
        outputZip = path.join(os.tmpdir(), `iflow_${Date.now()}_${flowName}.zip`);
        const packager = new IflowPackager();
        const resources = flow.getResources();
        const externalizedParameters = collectExternalizedParameters(flow);
        const layout = await packager.package(
            tempDir,
            flowName,
            outputZip,
            resources,
            externalizedParameters,
            options.layout
        );

        // 4. Read ZIP into buffer
        const zipBuffer = fs.readFileSync(outputZip);

        return { zip: zipBuffer, layout };
    } finally {
        // Cleanup temp directory
        if (fs.existsSync(tempDir)) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
        // Cleanup output ZIP
        if (outputZip && fs.existsSync(outputZip)) {
            fs.rmSync(outputZip, { force: true });
        }
    }
}

