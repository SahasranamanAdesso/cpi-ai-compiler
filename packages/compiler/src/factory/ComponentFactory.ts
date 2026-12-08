/**
 * ComponentFactory - Generic factory layer for creating components from AI JSON
 *
 * This module provides a generic public API for creating IFlow components
 * from AI-generated JSON without requiring component-specific knowledge in CAP.
 *
 * Architecture:
 * - Reuses existing SDK classes (Component, HttpAdapter, Router, etc.)
 * - Uses ComponentRegistry for metadata-driven creation
 * - Validates inputs and provides clear error messages
 * - Preserves all existing APIs and behavior
 *
 * Public APIs:
 * - createComponent(type, config): Create processing components
 * - createAdapter(type, direction, config): Create sender/receiver adapters
 * - fromJson(json): Create complete IFlow from AI JSON
 */

import { IFlow } from '../model/IFlow';
import { Component } from '../model/Component';
import { HttpAdapter } from '../model/HttpAdapter';
import { ODataAdapter } from '../model/ODataAdapter';
import { SftpAdapter } from '../model/SftpAdapter';
import { SoapAdapter } from '../model/SoapAdapter';
import { IdocAdapter } from '../model/IdocAdapter';
import { JdbcAdapter } from '../model/JdbcAdapter';
import { JdbcCall } from '../model/JdbcCall';
import { ProcessDirectAdapter } from '../model/ProcessDirectAdapter';
import { ProcessDirectCall } from '../model/ProcessDirectCall';
import { HttpCall } from '../model/HttpCall';
import { RfcAdapter } from '../model/RfcAdapter';
import { JmsAdapter } from '../model/JmsAdapter';
import { AmqpAdapter } from '../model/AmqpAdapter';
import { Router } from '../model/Router';
import { GroovyScript } from '../model/GroovyScript';
import { GroovyScriptGenerationOptions, augmentGroovyScriptWithMpl } from '../model/GroovyScriptGenerator';
import { DataStore } from '../model/DataStore';
import { Multicast } from '../model/Multicast';
import { Splitter } from '../model/Splitter';
import { Gather } from '../model/Gather';
import { MessageMapping } from '../model/MessageMapping';
import { XmlValidator } from '../model/XmlValidator';
import { XsltMapping } from '../model/XsltMapping';
import { ProcessCall } from '../model/ProcessCall';
import { LocalIntegrationProcess } from '../model/LocalIntegrationProcess';
import { ExceptionSubprocess } from '../model/ExceptionSubprocess';
import { GroovyResource } from '../model/GroovyResource';
import { MappingResource, MappingSchemaRef, MappingFieldRule } from '../model/MappingResource';
import { XsdResource } from '../model/XsdResource';
import { XsltResource } from '../model/XsltResource';
import { ComponentRegistry } from '../registry/ComponentRegistry';
import { IdGenerator } from '../utils/IdGenerator';
import { toXmlTechnicalName, ensureUniqueTechnicalName } from '../utils/XmlName';

/**
 * Normalizes Markdown URLs to plain URLs
 * Converts [https://example.com](https://example.com) → https://example.com
 * Also handles escaped variants
 */
function normalizeUrl(value: any): any {
    if (typeof value !== 'string') {
        return value;
    }

    // Match Markdown URL pattern: [url](url)
    // Also handles escaped characters like \[ \] \(  \)
    const markdownUrlPattern = /^\\?\[([^\]]+)\\?\]\\?\(\\?(\1)\\?\)$/;
    const match = value.match(markdownUrlPattern);

    if (match) {
        return match[1]; // Return the URL without Markdown formatting
    }

    return value;
}

/**
 * Normalizes an XSD schema reference for XmlValidator.
 *
 * SAP packages XSD resources at src/main/resources/xsd/{name}.xsd and expects
 * the XmlValidator's "xsd" property to reference them as "/xsd/{name}.xsd"
 * (evidence: POC.iflw XmlValidator step, <key>xsd</key><value>/xsd/ProductTarget.xsd</value>).
 * AI-generated JSON frequently supplies just the bare filename (e.g.
 * "CustomerSchema.xsd"), which SAP cannot resolve at runtime ("schema does
 * not exist"), even though the resource itself is packaged correctly.
 * This does not apply when xmlSchemaSource is "header" -- there, "xsd" is
 * unused (the schema path comes from a message header instead).
 */
function normalizeXsdPath(xsd: string, xmlSchemaSource: unknown): string {
    if (xmlSchemaSource === 'header') {
        return xsd;
    }
    if (!xsd || xsd.startsWith('/') || /^https?:\/\//i.test(xsd)) {
        return xsd;
    }
    return `/xsd/${xsd}`;
}

/**
 * SAP Content Modifier ("Enricher") body-modification-type values seen in
 * real exports: "constant" (OrderProcessingWithJDBC.json;
 * ComponentRegistry.Enricher.metadata.defaultProperties) and "expression"
 * (process_direct_reference.zip, CallActivity_53 "Set Error Details" inside
 * the Local Integration Process). Both are lowercase in every real export --
 * SAP is case-sensitive here, so a value like "Expression" is silently
 * accepted by this compiler today but produces a Content Modifier step SAP
 * treats as unconfigured (shown with its generic palette description,
 * "Modifies incoming message with additional information", instead of
 * actually running). No other bodyType value has been observed in any
 * export in this repo, so anything else is rejected rather than guessed.
 */
const CONTENT_MODIFIER_BODY_TYPES = ['constant', 'expression'];

/**
 * Properties an HttpCall (mid-flow Request Reply -> HTTP Receiver) accepts,
 * besides `name`. Each maps onto an HttpAdapter.receiver() option; anything
 * else is rejected rather than silently dropped. `channelName` is the HTTP
 * channel's own name (defaults to "HTTP", as SAP's editor names it).
 */
const HTTP_CALL_PROPERTIES = [
    'url', 'method', 'authentication', 'credentialName', 'timeout',
    'allowedRequestHeaders', 'allowedResponseHeaders', 'throwExceptionOnFailure', 'system', 'channelName'
];

/**
 * Header/property value types a Content Modifier row may use, as written by
 * SAP's editor (CustomerMasterCAP.zip CallActivity_35730 headerTable:
 * Type=constant). "expression"/"header"/"property"/"xpath" are the other
 * entries of the same Source Type dropdown.
 */
const CONTENT_MODIFIER_ROW_TYPES = ['constant', 'expression', 'header', 'property', 'xpath'];

/**
 * Encodes a friendly `[{ name, value, type? }]` list (or a `{ name: value }`
 * object) into SAP's "<row>...</row>" header/property table string. Cell
 * order and the empty Default/Datatype cells reproduce exactly what SAP's
 * editor writes (evidence: CustomerMasterCAP.zip CallActivity_35730
 * headerTable: <row><cell id='Action'>Create</cell><cell id='Type'>constant</cell>
 * <cell id='Value'>application/json</cell><cell id='Default'></cell>
 * <cell id='Name'>Content-Type</cell><cell id='Datatype'></cell></row>).
 */
function encodeContentModifierRows(rows: unknown, field: string): string {
    const list: Array<{ name: unknown; value: unknown; type?: unknown }> = Array.isArray(rows)
        ? rows
        : (rows && typeof rows === 'object')
            ? Object.entries(rows as Record<string, unknown>).map(([name, value]) => ({ name, value }))
            : (() => { throw new Error(`ContentModifier ${field} must be an array of { name, value, type? } or a { name: value } object`); })();

    const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return list.map(row => {
        if (!row || typeof row.name !== 'string' || row.name.trim() === '') {
            throw new Error(`Every ContentModifier ${field} entry requires a non-empty string "name"`);
        }
        const type = row.type === undefined ? 'constant' : String(row.type).toLowerCase();
        if (!CONTENT_MODIFIER_ROW_TYPES.includes(type)) {
            throw new Error(
                `Invalid ContentModifier ${field} type ${JSON.stringify(row.type)} for "${row.name}". ` +
                `Supported values: ${CONTENT_MODIFIER_ROW_TYPES.join(', ')}.`
            );
        }
        return `<row><cell id='Action'>Create</cell><cell id='Type'>${type}</cell>` +
            `<cell id='Value'>${escape(String(row.value ?? ''))}</cell><cell id='Default'></cell>` +
            `<cell id='Name'>${escape(row.name)}</cell><cell id='Datatype'></cell></row>`;
    }).join('');
}

/**
 * Validates and normalizes a ContentModifier ("Enricher") config's
 * properties against the real, evidence-backed schema
 * (ComponentRegistry.Enricher.metadata.defaultProperties: bodyType,
 * wrapContent, propertyTable, headerTable -- see ComponentRegistry.ts).
 *
 * This does NOT invent new properties or reject properties beyond this set
 * (ComponentMapper already merges in registry defaults for anything left
 * unset, and passes through anything else the caller supplies). It exists
 * because ComponentFactory previously passed every property straight
 * through with zero validation, which let a wrong-typed or wrong-cased
 * value silently reach the generated .iflw and produce a Content Modifier
 * step that does nothing (root cause of the reported "Prepare Order Data"
 * bug: `bodyType: "Expression"` (wrong case) + `wrapContent: false` (wrong
 * type -- serialized as the literal string "false", not real content)).
 *
 * @throws if bodyType is present but isn't "constant"/"expression"
 *         (case-insensitively); if wrapContent/propertyTable/headerTable
 *         are present but not strings.
 */
function validateContentModifierProperties(properties: Record<string, any>): Record<string, any> {
    const validated = { ...properties };

    // Friendly `headers`/`properties` lists -> SAP's encoded tables. An
    // explicit headerTable/propertyTable string wins if both are given.
    if (validated.headers !== undefined) {
        if (validated.headerTable === undefined) {
            validated.headerTable = encodeContentModifierRows(validated.headers, 'headers');
        }
        delete validated.headers;
    }
    if (validated.properties !== undefined) {
        if (validated.propertyTable === undefined) {
            validated.propertyTable = encodeContentModifierRows(validated.properties, 'properties');
        }
        delete validated.properties;
    }

    if (validated.bodyType !== undefined) {
        const normalized = String(validated.bodyType).toLowerCase();
        if (!CONTENT_MODIFIER_BODY_TYPES.includes(normalized)) {
            throw new Error(
                `Invalid ContentModifier bodyType: ${JSON.stringify(validated.bodyType)}. ` +
                `Supported values: ${CONTENT_MODIFIER_BODY_TYPES.join(', ')}.`
            );
        }
        validated.bodyType = normalized;
    }

    for (const key of ['wrapContent', 'propertyTable', 'headerTable']) {
        if (validated[key] !== undefined && typeof validated[key] !== 'string') {
            throw new Error(
                `ContentModifier property "${key}" must be a string (got ${typeof validated[key]}: ${JSON.stringify(validated[key])}). ` +
                `${key === 'wrapContent' ? 'It holds the actual message body content/expression, not a flag.' : 'It holds SAP\'s "<row>...</row>"-encoded table markup, not a flag.'}`
            );
        }
    }

    return validated;
}

/**
 * Normalizes all string values in a config object
 */
function normalizeConfig(config: Record<string, any>): Record<string, any> {
    const normalized: Record<string, any> = {};

    for (const [key, value] of Object.entries(config)) {
        normalized[key] = normalizeUrl(value);
    }

    return normalized;
}

/**
 * Supported component types
 */
export type ComponentType =
    | 'ContentModifier'
    | 'Router'
    | 'GroovyScript'
    | 'DataStore'
    | 'Multicast'
    | 'Splitter'
    | 'Gather'
    | 'MessageMapping'
    | 'XmlValidator'
    | 'XsltMapping'
    | 'ProcessCall'
    | 'JdbcCall'
    | 'ProcessDirectCall'
    | 'HttpCall'
    | 'RFC'
    | 'JMS'
    | 'AMQP';

/**
 * Supported adapter types
 */
export type AdapterType =
    | 'HTTP'
    | 'HTTPS'
    | 'OData'
    | 'SFTP'
    | 'SOAP'
    | 'IDoc'
    | 'JDBC'
    | 'ProcessDirect'
    | 'RFC'
    | 'JMS'
    | 'AMQP';

/**
 * Adapter direction
 */
export type AdapterDirection = 'Sender' | 'Receiver';

/**
 * Component configuration (generic key-value properties)
 */
export interface ComponentConfig {
    name?: string;  // Optional - will be auto-generated if not provided
    [key: string]: any;
}

/**
 * Adapter configuration (generic key-value properties)
 */
export interface AdapterConfig {
    name?: string;
    [key: string]: any;
}

/**
 * Resource configuration
 */
export interface ResourceConfig {
    type: 'groovy' | 'mapping' | 'xsd' | 'xslt';
    name: string;
    content: string;
    /**
     * type: 'mapping' only. Names the ALREADY-DECLARED xsd resource (must
     * also appear as its own { type: 'xsd', name: ... } entry in this same
     * resources[] array) this mapping's source structure comes from, plus
     * that schema's root element name. Both fields are required together
     * when supplied. Omitting both is allowed (falls back to an unlinked
     * mapping the user configures graphically in SAP after import) --
     * omitting only one is an error, and naming an xsd that isn't actually
     * declared in resources[] is an error (a Message Mapping must never
     * reference a schema that isn't packaged).
     */
    sourceXsd?: string;
    sourceRootElement?: string;
    /** type: 'mapping' only. Same as sourceXsd/sourceRootElement, for the target structure. */
    targetXsd?: string;
    targetRootElement?: string;
    /**
     * type: 'mapping' only. Explicit list of direct source-field ->
     * target-field mappings, e.g. `[{ sourcePath: "Name", targetPath: "Name" }]`,
     * or for a nested structure `{ sourcePath: "Address/City", targetPath: "Address/City" }`.
     * Requires sourceXsd/sourceRootElement AND targetXsd/targetRootElement to
     * also be set. Each path segment must actually be declared as an
     * `<xs:element name="...">` somewhere in the corresponding xsd resource's
     * content -- a field that doesn't exist in the real schema is rejected,
     * not silently accepted (a Message Mapping must never claim to map a
     * field that isn't actually there). Without this, an auto-generated
     * mapping links the source/target structures but maps no individual
     * fields, so SAP shows every target field as unmapped (red).
     */
    fieldMappings?: Array<{ sourcePath: string; targetPath: string }>;
}

/**
 * Connection configuration
 */
export interface ConnectionConfig {
    from: string;
    to: string;
}

/**
 * IFlow JSON structure
 */
export interface IFlowJson {
    name: string;
    sender?: {
        type: AdapterType;
        config: AdapterConfig;
    };
    receiver?: {
        type: AdapterType;
        config: AdapterConfig;
    };
    components?: Array<{
        id?: string;
        type: ComponentType;
        config: ComponentConfig;
    }>;
    connections?: ConnectionConfig[];
    resources?: ResourceConfig[];
    /** Display name of the main process's Start event (default "Start"). */
    startEventName?: string;
    /** Display name of the main process's End event (default "End"). */
    endEventName?: string;
    subProcesses?: Array<{
        /**
         * Logical reference key for this Local Integration Process, used by
         * a ProcessCall component's `config.processId` anywhere in this
         * JSON (main components, another subProcess, or an
         * exceptionSubprocess) to target it -- resolved automatically to
         * the actual generated technical process id by fromJson(). Falls
         * back to `name` as the lookup key if omitted, but an explicit `id`
         * is recommended since two subProcesses could share a display name.
         */
        id?: string;
        name: string;
        components?: Array<{
            id?: string;
            type: ComponentType;
            config: ComponentConfig;
        }>;
        connections?: ConnectionConfig[];
    }>;
    exceptionSubprocesses?: Array<{
        name: string;
        components?: Array<{
            id?: string;
            type: ComponentType;
            config: ComponentConfig;
        }>;
        connections?: ConnectionConfig[];
    }>;
}

/**
 * Resolves the final, XML-safe, iFlow-unique technical ID for a component
 * defined in AI JSON.
 *
 * Root cause of CP-001 ("Duplicate component ID: ProcessCall_1786467900757"):
 * several Component subclasses fall back to a `Date.now()`-based id when no
 * id is supplied, and that fallback can collide when two components of the
 * same type are constructed within the same millisecond. Passing an
 * AI-supplied `compDef.id` through avoids that fallback entirely -- but the
 * factory was not: (a) guaranteeing that id is a valid XML NCName (an AI
 * might supply a human-readable id containing spaces), or (b) guarding
 * against two different components resolving to the same id (whether two
 * identical raw ids, or two different display names/ids that sanitize to
 * the same technical name).
 *
 * This closes both gaps for every component created via fromJson(), while
 * leaving the per-class Date.now() fallback untouched as a safety net for
 * direct createComponent()/model-class usage outside fromJson() (the
 * existing "Extended API" style documented in this SDK), where no shared
 * `usedIds` set exists to dedupe against.
 *
 * @param rawId - The `id` field from the AI JSON component definition, if any
 * @param type - Component type, used only to seed a fallback id prefix
 * @param usedIds - Technical ids already assigned within this fromJson() call
 */
function resolveComponentId(rawId: string | undefined, type: string, usedIds: Set<string>): string {
    const sanitized = rawId ? toXmlTechnicalName(rawId, '') : '';
    const candidate = sanitized || IdGenerator.next(type);
    return ensureUniqueTechnicalName(candidate, usedIds);
}

/**
 * Resolves a ProcessCall's `config.processId` from the AI-supplied logical
 * subProcess reference key (the `id`, or `name` if no `id` was given -- see
 * `IFlowJson.subProcesses[].id`) to the actual generated technical id of the
 * matching LocalIntegrationProcess.
 *
 * Root cause this fixes ("The assigned Local Integration Process does not
 * exist" in SAP): a ProcessCall's `processId` must equal the exact `id` of a
 * `<bpmn2:process>` element declared elsewhere in the same .iflw (evidence:
 * process_direct_reference.zip, CallActivity_45's `processId=Process_49`
 * exactly matches the sibling `<bpmn2:process id="Process_49">`). Callers
 * building AI JSON have no way to predict that generated technical id ahead
 * of time, so without this resolution step `processId` was always either a
 * made-up string (matching nothing) or required the caller to already know
 * SAP-internal id generation -- neither is workable. This lets the caller
 * write a human-chosen key instead and resolves it here, exactly the same
 * way `componentMap` already resolves connection `from`/`to` by the AI's
 * own component ids.
 *
 * A `processId` that doesn't match any declared subProcess is left
 * unchanged (not an error here) -- `validate()`'s PC-001 check catches that
 * case explicitly, with a clearer message than a thrown exception this deep
 * in construction would give.
 */
function resolveProcessCallProcessId(
    type: string,
    config: ComponentConfig,
    subProcessMap: Map<string, LocalIntegrationProcess>
): ComponentConfig {
    if (type !== 'ProcessCall' || config.processId === undefined) {
        return config;
    }
    const target = subProcessMap.get(config.processId);
    if (!target) {
        return config;
    }
    return { ...config, processId: target.id };
}

/**
 * Builds a `MappingSchemaRef` for one side (source/target) of a mapping
 * resource definition from its `xsdKey`/`rootElementKey` fields (e.g.
 * "sourceXsd"/"sourceRootElement"), or returns undefined if neither is
 * present.
 *
 * Root cause this guards against (reported via a real generated ZIP,
 * CustomerSyncFlow.zip): a Message Mapping's auto-generated .mmap
 * previously always linked invented filenames ("SourceSchema.xsd"/
 * "TargetSchema.xsd") that were never actually packaged, so SAP opened the
 * mapping with empty structures and validation errors. This function
 * enforces that a caller-supplied schema reference is both complete (xsd
 * filename AND root element together, never just one) and actually
 * packaged (the named xsd must appear as its own `{ type: 'xsd' }` entry
 * in the same resources[] array) -- never silently accepting a reference
 * to a file that isn't in the ZIP.
 *
 * @throws if only one of xsdKey/rootElementKey is supplied, or if the
 *         named xsd isn't declared as its own resource in this JSON.
 */
function resolveMappingSchemaRef(
    xsdKey: 'sourceXsd' | 'targetXsd',
    rootElementKey: 'sourceRootElement' | 'targetRootElement',
    resDef: ResourceConfig,
    declaredXsdNames: Set<string>
): MappingSchemaRef | undefined {
    const xsd = resDef[xsdKey];
    const rootElement = resDef[rootElementKey];

    if (xsd === undefined && rootElement === undefined) {
        return undefined;
    }
    if (xsd === undefined || rootElement === undefined) {
        throw new Error(
            `Mapping resource "${resDef.name}": "${xsdKey}" and "${rootElementKey}" must be supplied together ` +
            `(got ${xsdKey}=${JSON.stringify(xsd)}, ${rootElementKey}=${JSON.stringify(rootElement)}).`
        );
    }
    if (!declaredXsdNames.has(xsd)) {
        throw new Error(
            `Mapping resource "${resDef.name}" references ${xsdKey}="${xsd}", but no resource of type "xsd" named "${xsd}" ` +
            `is declared in resources[]. A Message Mapping must only reference XSD schemas that are actually packaged -- ` +
            `add { "type": "xsd", "name": "${xsd}", "content": "..." } to resources[], or remove this reference.`
        );
    }

    return { xsd, rootElement };
}

/**
 * Checks whether an XSD schema's raw content declares an element named
 * `elementName` (i.e. contains `<xs:element name="elementName">` under any
 * namespace prefix, or none). This is a lightweight text check, not a full
 * XSD parse -- it confirms the name exists somewhere in the schema, not
 * that it sits at the exact nested position a multi-segment path implies.
 * That's an intentional, documented limitation (see
 * commit13_message-mapping-field-mappings.readme): it is still real
 * evidence against the actual schema, catching the concrete reported
 * failure mode (a field that doesn't exist in the XSD at all), without
 * this compiler needing to carry a full XML Schema parser.
 */
function xsdDeclaresElement(xsdContent: string, elementName: string): boolean {
    const escaped = elementName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?element\\b[^>]*\\bname\\s*=\\s*["']${escaped}["']`, 'i');
    return pattern.test(xsdContent);
}

/**
 * Builds and validates the `MappingFieldRule[]` for a mapping resource
 * definition's `fieldMappings` (if any).
 *
 * Root cause this guards against (reported live: a generated CustomerSyncFlow
 * whose Message Mapping opened in SAP with the correct Source/Target
 * structures, but every target field shown unmapped/red): linking schemas
 * alone tells SAP what the structures ARE, but produces zero field-level
 * `<brick>` mapping expressions. This function turns the caller's explicit
 * `{ sourcePath, targetPath }` pairs into validated `MappingFieldRule`s so
 * `MappingResource` can emit a real direct-mapping brick per pair -- never
 * inferring/guessing a field correspondence by name-matching (a wrong
 * auto-match would itself be a fake mapping).
 *
 * @throws if fieldMappings is given without both a source and target schema
 *         reference, or if a path segment doesn't correspond to any element
 *         actually declared in that side's XSD content.
 */
function resolveMappingFieldRules(
    resDef: ResourceConfig,
    sourceSchema: MappingSchemaRef | undefined,
    targetSchema: MappingSchemaRef | undefined,
    xsdContentByName: Map<string, string>
): MappingFieldRule[] | undefined {
    const rules = resDef.fieldMappings;
    if (!rules || rules.length === 0) {
        return undefined;
    }

    if (!sourceSchema || !targetSchema) {
        throw new Error(
            `Mapping resource "${resDef.name}" declares fieldMappings, but is missing sourceXsd/sourceRootElement ` +
            `and/or targetXsd/targetRootElement. Field mapping paths are resolved against the real schema root, so ` +
            `both the source and target schema references must be set first.`
        );
    }

    const sourceXsdContent = xsdContentByName.get(sourceSchema.xsd) ?? '';
    const targetXsdContent = xsdContentByName.get(targetSchema.xsd) ?? '';

    return rules.map((rule, index) => {
        if (!rule.sourcePath || !rule.targetPath) {
            throw new Error(
                `Mapping resource "${resDef.name}" fieldMappings[${index}] must have both "sourcePath" and "targetPath" ` +
                `(got sourcePath=${JSON.stringify(rule.sourcePath)}, targetPath=${JSON.stringify(rule.targetPath)}).`
            );
        }

        for (const segment of rule.sourcePath.split('/').filter(Boolean)) {
            if (!xsdDeclaresElement(sourceXsdContent, segment)) {
                throw new Error(
                    `Mapping resource "${resDef.name}" fieldMappings[${index}].sourcePath="${rule.sourcePath}" references ` +
                    `field "${segment}", but no <xs:element name="${segment}"> is declared in "${sourceSchema.xsd}". ` +
                    `A Message Mapping must only map fields that actually exist in the packaged source schema.`
                );
            }
        }
        for (const segment of rule.targetPath.split('/').filter(Boolean)) {
            if (!xsdDeclaresElement(targetXsdContent, segment)) {
                throw new Error(
                    `Mapping resource "${resDef.name}" fieldMappings[${index}].targetPath="${rule.targetPath}" references ` +
                    `field "${segment}", but no <xs:element name="${segment}"> is declared in "${targetSchema.xsd}". ` +
                    `A Message Mapping must only map fields that actually exist in the packaged target schema.`
                );
            }
        }

        return { sourcePath: rule.sourcePath, targetPath: rule.targetPath };
    });
}

/**
 * Creates a processing component from type and configuration
 *
 * @param type - Component type (ContentModifier, Router, GroovyScript, etc.)
 * @param config - Component configuration with name and type-specific properties
 * @param id - Optional component ID (if not provided, auto-generated)
 * @returns Component instance
 * @throws Error if type is unsupported
 *
 * @example
 * ```typescript
 * // Content Modifier
 * const cm = createComponent('ContentModifier', {
 *     name: 'Set Headers',
 *     headers: { Country: 'IN' }
 * });
 *
 * // Router
 * const router = createComponent('Router', {
 *     name: 'Route by Type',
 *     routes: [
 *         { condition: "${header.type} == 'A'", target: 'componentA' },
 *         { condition: "${header.type} == 'B'", target: 'componentB' }
 *     ]
 * });
 *
 * // Groovy Script
 * const script = createComponent('GroovyScript', {
 *     name: 'Transform',
 *     scriptName: 'transform.groovy'
 * });
 *
 * // With custom ID
 * const cmWithId = createComponent('ContentModifier', {
 *     name: 'Set Headers',
 *     headers: { Country: 'IN' }
 * }, 'modifier1');
 * ```
 */
export function createComponent(type: ComponentType, config: ComponentConfig, id?: string): Component {
    const { name, ...properties } = config;

    // Generate default name if not provided
    const componentName = name || `${type} ${id || IdGenerator.next('Comp')}`;

    switch (type) {
        case 'ContentModifier':
            // Map to Enricher registry key. Properties are validated against
            // the real schema (bodyType/wrapContent/propertyTable/headerTable
            // -- see validateContentModifierProperties()) then passed through;
            // ComponentMapper merges in registry defaults for anything unset.
            return new Component(
                id || IdGenerator.next('Enricher'),
                componentName,
                'Enricher',
                validateContentModifierProperties(properties)
            );

        case 'Router':
            const router = new Router(componentName, properties, id);
            // Apply routes if provided
            if (config.routes && Array.isArray(config.routes)) {
                for (const route of config.routes) {
                    if (route.condition) {
                        router.when(route.condition, route.name);
                        if (route.target) {
                            router.to(route.target);
                        }
                    }
                }
            }
            // Apply default route if provided
            if (config.defaultRoute) {
                router.otherwise(config.defaultRoute.name);
                if (config.defaultRoute.target) {
                    router.to(config.defaultRoute.target);
                }
            }
            return router;

        case 'GroovyScript': {
            const {
                scriptName: rawScriptName,
                scriptContent,
                mplCustomHeaders,
                setHeaders,
                setProperties,
                inputValidation,
                responseProcessing,
                ...groovyAdditionalProps
            } = properties;

            const hasGenerationConfig =
                scriptContent !== undefined ||
                mplCustomHeaders !== undefined ||
                setHeaders !== undefined ||
                setProperties !== undefined ||
                inputValidation !== undefined ||
                responseProcessing !== undefined;

            if (!rawScriptName && !hasGenerationConfig) {
                throw new Error('GroovyScript requires scriptName property');
            }

            const baseScriptName = rawScriptName
                ? String(rawScriptName).trim().replace(/^\/?script\//, '')
                : `${toXmlTechnicalName(id || componentName, 'script')}.groovy`;

            const finalScriptName = baseScriptName.endsWith('.groovy')
                ? baseScriptName
                : `${baseScriptName}.groovy`;

            const scriptConfig: GroovyScriptGenerationOptions | undefined = (
                mplCustomHeaders !== undefined ||
                setHeaders !== undefined ||
                setProperties !== undefined ||
                inputValidation !== undefined ||
                responseProcessing !== undefined
            )
                ? {
                    mplCustomHeaders,
                    setHeaders,
                    setProperties,
                    inputValidation,
                    responseProcessing
                }
                : undefined;

            return new GroovyScript(
                componentName,
                finalScriptName,
                groovyAdditionalProps,
                id,
                scriptConfig,
                scriptContent !== undefined ? String(scriptContent) : undefined
            );
        }

        case 'DataStore':
            const operation = config.operation || 'put';
            const storageName = config.storageName;
            const entryId = config.entryId || '';

            if (!storageName) {
                throw new Error('DataStore requires storageName property');
            }

            switch (operation) {
                case 'put':
                    return DataStore.Write(componentName, storageName, entryId, {
                        visibility: config.visibility,
                        encrypt: config.encrypt,
                        expire: config.expire,
                        alertThreshold: config.alertThreshold
                    });
                case 'get':
                    return DataStore.Get(componentName, storageName, entryId);
                case 'delete':
                    return DataStore.Delete(componentName, storageName, entryId);
                default:
                    throw new Error(`Unsupported DataStore operation: ${operation}`);
            }

        case 'Multicast':
            return new Multicast(componentName, id);

        case 'Splitter':
            if (!config.expression) {
                throw new Error('Splitter requires expression property');
            }
            return new Splitter(
                componentName,
                config.expression,
                {
                    exprType: config.expressionType || 'XPath',
                    Streaming: config.streaming,
                    ParallelProcessing: config.parallelProcessing,
                    StopOnExecution: config.stopOnException
                },
                id
            );

        case 'Gather':
            return new Gather(
                componentName,
                config.aggregationAlgorithm || 'sap-identical-multi-mapping',
                {
                    messageType: config.messageType,
                    targetXPath: config.targetXPath,
                    sourceXPath: config.sourceXPath
                },
                id
            );

        case 'MessageMapping':
            if (!config.mappingName) {
                throw new Error('MessageMapping requires mappingName property');
            }
            // Filter out mappingName from properties to avoid duplicate in BPMN output
            const { mappingName: _, ...mappingProps } = properties;
            return new MessageMapping(componentName, config.mappingName, mappingProps, id);

        case 'XmlValidator': {
            if (!config.xsd) {
                throw new Error('XmlValidator requires xsd property');
            }
            // XmlValidator's constructor spreads additionalProperties last, so a
            // raw "xsd" left in `properties` would silently override the
            // normalized path below. Strip it out, same pattern used for
            // MessageMapping's mappingName.
            const { xsd: _xsd, ...xmlValidatorProps } = properties;
            return new XmlValidator(
                componentName,
                normalizeXsdPath(config.xsd, config.xmlSchemaSource),
                config.preventException !== undefined ? config.preventException : false,
                xmlValidatorProps,
                id
            );
        }

        case 'XsltMapping':
            if (!config.mappingName) {
                throw new Error('XsltMapping requires mappingName property');
            }
            return new XsltMapping(
                componentName,
                config.mappingName,
                config.outputFormat || 'Bytes',
                properties,
                id
            );

        case 'ProcessCall':
            if (!config.processId) {
                throw new Error('ProcessCall requires processId property');
            }
            return new ProcessCall(
                componentName,
                config.processId,
                config.looping !== undefined ? config.looping : false,
                properties,
                id
            );

        case 'JdbcCall': {
            if (!config.dataSourceAlias) {
                throw new Error('JdbcCall requires dataSourceAlias property');
            }
            // JdbcAdapter.receiver validates the property set itself (unknown
            // JDBC properties throw) -- pass everything through as-is.
            const adapter = JdbcAdapter.receiver({
                name: componentName,
                ...properties
            } as any);
            return new JdbcCall(componentName, adapter, id);
        }

        case 'ProcessDirectCall': {
            if (!config.address) {
                throw new Error('ProcessDirectCall requires address property');
            }
            // ProcessDirectAdapter.receiver validates the property set itself
            // (unknown properties throw) -- pass everything through as-is.
            const adapter = ProcessDirectAdapter.receiver({
                name: componentName,
                ...properties
            } as any);
            return new ProcessDirectCall(componentName, adapter, id);
        }

        case 'HttpCall': {
            if (!config.url) {
                throw new Error('HttpCall requires url property');
            }
            const unsupported = Object.keys(properties).filter(k => !HTTP_CALL_PROPERTIES.includes(k));
            if (unsupported.length > 0) {
                throw new Error(
                    `Unsupported HttpCall properties: ${unsupported.join(', ')}. ` +
                    `Supported: name, ${HTTP_CALL_PROPERTIES.join(', ')}.`
                );
            }
            return HttpCall.call(componentName, {
                ...normalizeConfig(properties),
                name: properties.channelName
            } as any, id);
        }

        case 'RFC':
            // RFC has no mid-flow BPMN representation in SAP Cloud
            // Integration -- evidence (rfc_reference.zip) shows it is
            // always the flow's own receiver adapter (EndEvent ->
            // Participant, the same shape as HTTP/SOAP/SFTP/IDoc), never a
            // serviceTask/callActivity step. fromJson() normalizes a
            // components[] entry with type "RFC" into "receiver" before
            // this function is ever called (see normalizeRfcComponents()),
            // so this only throws when createComponent('RFC', ...) is
            // called directly, bypassing that normalization -- give a
            // clear, actionable message instead of the generic
            // "Unsupported component type" error.
            throw new Error(
                'RFC has no mid-flow component representation in SAP Cloud Integration -- ' +
                'it is always the flow\'s receiver adapter. Use `receiver: { type: "RFC", config: {...} } ` ' +
                'instead of a components[] entry. (fromJson() normalizes this automatically when RFC ' +
                'appears in "components" -- this error only occurs when calling createComponent() directly.)'
            );

        case 'JMS':
            // JMS has no mid-flow BPMN representation in SAP Cloud
            // Integration either -- evidence (jms_reference.zip) shows both
            // its Sender (Participant -> StartEvent) and Receiver
            // (EndEvent -> Participant) messageFlows using the same
            // flow-level shape as HTTP/SOAP/SFTP/IDoc/RFC, never a
            // serviceTask/callActivity step. Use `sender`/`receiver: {
            // type: "JMS", config: {...} }` instead of a components[] entry.
            throw new Error(
                'JMS has no mid-flow component representation in SAP Cloud Integration -- ' +
                'it is always a flow-level sender or receiver adapter. Use `sender: { type: "JMS", config: {...} }` ' +
                'or `receiver: { type: "JMS", config: {...} }` instead of a components[] entry.'
            );

        case 'AMQP':
            // AMQP has no mid-flow BPMN representation in SAP Cloud
            // Integration either -- evidence (amqp_reference.zip) shows
            // only a Sender messageFlow (Participant -> StartEvent), the
            // same flow-level shape as every other sender adapter, never a
            // serviceTask/callActivity step, and no Receiver at all. Use
            // `sender: { type: "AMQP", config: {...} }` instead of a
            // components[] entry.
            throw new Error(
                'AMQP has no mid-flow component representation in SAP Cloud Integration -- ' +
                'it is always a flow-level sender adapter (no AMQP receiver is evidenced either). ' +
                'Use `sender: { type: "AMQP", config: {...} }` instead of a components[] entry.'
            );

        default:
            throw new Error(`Unsupported component type: ${type}`);
    }
}

/**
 * Creates an adapter from type, direction, and configuration
 *
 * @param type - Adapter type (HTTP, HTTPS, OData, SFTP, SOAP, IDoc)
 * @param direction - Sender or Receiver
 * @param config - Adapter configuration
 * @returns Adapter instance (HttpAdapter, ODataAdapter, etc.)
 * @throws Error if type is unsupported
 *
 * @example
 * ```typescript
 * // HTTPS Sender
 * const sender = createAdapter('HTTPS', 'Sender', {
 *     address: '/api/orders'
 * });
 *
 * // HTTP Receiver
 * const receiver = createAdapter('HTTP', 'Receiver', {
 *     url: 'https://api.example.com/orders',
 *     method: 'POST'
 * });
 *
 * // OData Query
 * const odata = createAdapter('OData', 'Receiver', {
 *     resourcePath: 'Orders',
 *     operation: 'Query',
 *     filter: "Status eq 'Open'"
 * });
 * ```
 */
export function createAdapter(
    type: AdapterType,
    direction: AdapterDirection,
    config: AdapterConfig
): HttpAdapter | ODataAdapter | SftpAdapter | SoapAdapter | IdocAdapter | JdbcAdapter | ProcessDirectAdapter | RfcAdapter | JmsAdapter | AmqpAdapter {
    // Normalize config (convert Markdown URLs to plain URLs)
    const normalizedConfig = normalizeConfig(config);

    switch (type) {
        case 'HTTP':
        case 'HTTPS':
            if (direction === 'Sender') {
                return HttpAdapter.sender({
                    name: normalizedConfig.name,
                    address: normalizedConfig.address || '/',
                    protocol: type,
                    allowedMethods: normalizedConfig.allowedMethods,
                    authentication: normalizedConfig.authentication,
                    userRole: normalizedConfig.userRole,
                    maximumBodySize: normalizedConfig.maximumBodySize,
                    system: normalizedConfig.system
                });
            } else {
                return HttpAdapter.receiver({
                    name: normalizedConfig.name,
                    url: normalizedConfig.url,
                    method: normalizedConfig.method,
                    protocol: type,
                    authentication: normalizedConfig.authentication,
                    credentialName: normalizedConfig.credentialName,
                    timeout: normalizedConfig.timeout,
                    allowedResponseHeaders: normalizedConfig.allowedResponseHeaders,
                    allowedRequestHeaders: normalizedConfig.allowedRequestHeaders,
                    system: normalizedConfig.system
                });
            }

        case 'OData':
            if (direction === 'Sender') {
                return ODataAdapter.sender({
                    name: normalizedConfig.name || 'OData Sender',
                    resourcePath: normalizedConfig.resourcePath || '',
                    version: normalizedConfig.version,
                    pollingInterval: normalizedConfig.pollingInterval,
                    authentication: normalizedConfig.authentication,
                    credentialName: normalizedConfig.credentialName,
                    filter: normalizedConfig.filter,
                    select: normalizedConfig.select
                });
            } else {
                return ODataAdapter.receiver({
                    name: normalizedConfig.name || 'OData Receiver',
                    resourcePath: normalizedConfig.resourcePath || '',
                    operation: normalizedConfig.operation || 'Query',
                    address: normalizedConfig.address,
                    version: normalizedConfig.version,
                    authentication: normalizedConfig.authentication,
                    credentialName: normalizedConfig.credentialName,
                    timeout: normalizedConfig.timeout,
                    filter: normalizedConfig.filter,
                    select: normalizedConfig.select,
                    expand: normalizedConfig.expand,
                    top: normalizedConfig.top,
                    skip: normalizedConfig.skip
                });
            }

        case 'SFTP':
            if (direction === 'Sender') {
                return SftpAdapter.sender({
                    name: normalizedConfig.name,
                    directory: normalizedConfig.directory || '/',
                    filePattern: normalizedConfig.filePattern,
                    host: normalizedConfig.host || '',
                    port: normalizedConfig.port,
                    credentialName: normalizedConfig.credentialName || '',
                    authentication: normalizedConfig.authentication,
                    privateKeyAlias: normalizedConfig.privateKeyAlias,
                    pollingInterval: normalizedConfig.pollingInterval,
                    maxMessagesPerPoll: normalizedConfig.maxMessagesPerPoll,
                    postProcessing: normalizedConfig.postProcessing,
                    archiveDirectory: normalizedConfig.archiveDirectory,
                    sorting: normalizedConfig.sorting
                });
            } else {
                return SftpAdapter.receiver({
                    name: normalizedConfig.name,
                    directory: normalizedConfig.directory || '/',
                    fileName: normalizedConfig.fileName || '',
                    host: normalizedConfig.host || '',
                    port: normalizedConfig.port,
                    credentialName: normalizedConfig.credentialName || '',
                    authentication: normalizedConfig.authentication,
                    privateKeyAlias: normalizedConfig.privateKeyAlias,
                    fileExists: normalizedConfig.fileExists,
                    createDirectory: normalizedConfig.createDirectory
                });
            }

        case 'SOAP':
            if (direction === 'Sender') {
                // SOAP Sender not commonly used, create basic adapter.
                // Constructed directly (SoapAdapter has no .sender() factory)
                // so, unlike .receiver(), the channel name must be sanitized
                // here rather than inside the class.
                const soapSenderDisplayName = normalizedConfig.name || 'SOAP Sender';
                const soapSenderChannelName = toXmlTechnicalName(soapSenderDisplayName, 'SOAP_Sender');
                return new SoapAdapter(
                    soapSenderChannelName,
                    'Sender',
                    {
                        address: normalizedConfig.address || '/',
                        ...normalizedConfig,
                        // SAP rejects whitespace in this "Name" property too,
                        // not just the channel name -- use the same
                        // sanitized value.
                        Name: soapSenderChannelName,
                        Description: ''
                    }
                );
            } else {
                return SoapAdapter.receiver({
                    name: normalizedConfig.name || 'SOAP Receiver',
                    url: normalizedConfig.url,
                    soapAction: normalizedConfig.soapAction,
                    soapVersion: normalizedConfig.soapVersion,
                    authentication: normalizedConfig.authentication,
                    credentialName: normalizedConfig.credentialName,
                    timeout: normalizedConfig.timeout,
                    wsSecurity: normalizedConfig.wsSecurity,
                    privateKeyAlias: normalizedConfig.privateKeyAlias,
                    proxyType: normalizedConfig.proxyType,
                    locationId: normalizedConfig.locationId
                });
            }

        case 'IDoc':
            if (direction === 'Sender') {
                return IdocAdapter.sender({
                    name: normalizedConfig.name || 'IDoc Sender',
                    address: normalizedConfig.address || '',
                    credentialName: normalizedConfig.credentialName || ''
                });
            } else {
                return IdocAdapter.receiver({
                    name: normalizedConfig.name || 'IDoc Receiver',
                    address: normalizedConfig.address || '',
                    credentialName: normalizedConfig.credentialName || '',
                    locationId: normalizedConfig.locationId,
                    sapMessageIdDetermination: normalizedConfig.sapMessageIdDetermination,
                    timeout: normalizedConfig.timeout,
                    compressMessage: normalizedConfig.compressMessage
                });
            }

        case 'JDBC':
            if (direction === 'Sender') {
                throw new Error('JDBC adapter does not support Sender direction (SAP CPI has no JDBC sender)');
            }
            return JdbcAdapter.receiver({
                name: normalizedConfig.name,
                dataSourceAlias: normalizedConfig.dataSourceAlias,
                system: normalizedConfig.system,
                connectionTimeout: normalizedConfig.connectionTimeout,
                queryTimeout: normalizedConfig.queryTimeout,
                maxRecords: normalizedConfig.maxRecords,
                batchMode: normalizedConfig.batchMode,
                batchOperation: normalizedConfig.batchOperation
            });

        case 'ProcessDirect':
            if (direction === 'Sender') {
                return ProcessDirectAdapter.sender({
                    name: normalizedConfig.name,
                    address: normalizedConfig.address,
                    system: normalizedConfig.system
                });
            }
            return ProcessDirectAdapter.receiver({
                name: normalizedConfig.name,
                address: normalizedConfig.address,
                system: normalizedConfig.system
            });

        case 'RFC':
            if (direction === 'Sender') {
                throw new Error('RFC adapter does not support Sender direction (SAP CPI has no RFC sender -- RFC is always an outbound call from CPI into an SAP system)');
            }
            // Unlike the other flow-level adapter cases above (which
            // enumerate known config fields only), this spreads the full
            // config through: RFC has no mid-flow call component to catch
            // an unsupported property the way JdbcCall/ProcessDirectCall do
            // for their adapters, so this is the only place a typo'd or
            // invented RFC property can be rejected end-to-end via
            // fromJson() rather than silently dropped. RfcAdapter.receiver()
            // itself throws on any key outside its documented set.
            return RfcAdapter.receiver({ ...normalizedConfig } as any);

        case 'JMS':
            // Like RFC above, JMS has no mid-flow call component to catch
            // an unsupported property, so the full config is spread through
            // rather than enumerated -- JmsAdapter.sender()/.receiver()
            // itself throws on any key outside its documented set. Unlike
            // RFC, JMS genuinely supports both directions (evidence:
            // jms_reference.zip).
            if (direction === 'Sender') {
                return JmsAdapter.sender({ ...normalizedConfig } as any);
            }
            return JmsAdapter.receiver({ ...normalizedConfig } as any);

        case 'AMQP':
            // Like RFC/JMS above, AMQP has no mid-flow call component to
            // catch an unsupported property, so the full config is spread
            // through -- AmqpAdapter.sender() itself throws on any key
            // outside its documented set. Unlike JMS/Process Direct, AMQP
            // is Sender-only (evidence: amqp_reference.zip has no Receiver
            // AMQP messageFlow).
            if (direction === 'Receiver') {
                throw new Error('AMQP adapter does not support Receiver direction (no AMQP receiver is evidenced in the reference export -- AMQP here is always a Sender consuming from SAP Event Mesh)');
            }
            return AmqpAdapter.sender({ ...normalizedConfig } as any);

        default:
            throw new Error(`Unsupported adapter type: ${type}`);
    }
}

/**
 * Creates a complete IFlow from AI-generated JSON
 *
 * @param json - IFlow JSON structure
 * @returns IFlow instance with all components, adapters, and connections
 * @throws Error if JSON structure is invalid
 *
 * @example
 * ```typescript
 * const json = {
 *     name: "Order Processing",
 *     sender: {
 *         type: "HTTPS",
 *         config: { address: "/api/orders" }
 *     },
 *     components: [
 *         {
 *             id: "script1",
 *             type: "GroovyScript",
 *             config: {
 *                 name: "Transform",
 *                 scriptName: "transform.groovy"
 *             }
 *         }
 *     ],
 *     receiver: {
 *         type: "HTTP",
 *         config: {
 *             url: "https://api.example.com/orders",
 *             method: "POST"
 *         }
 *     },
 *     connections: [
 *         { from: "StartEvent", to: "script1" },
 *         { from: "script1", to: "EndEvent" }
 *     ],
 *     resources: [
 *         {
 *             type: "groovy",
 *             name: "transform.groovy",
 *             content: "def Message processData(Message message) { ... }"
 *         }
 *     ]
 * };
 *
 * const flow = fromJson(json);
 * const zipBuffer = await compileToZip(flow);
 * ```
 */

/**
 * Normalizes a common AI-generated JSON mistake: declaring RFC as a
 * mid-flow "component" step (e.g. `{ id: "rfc_receiver_component", type:
 * "RFC", config: {...} }`) instead of, or in addition to, the compiler's
 * actual RFC representation, `receiver: { type: "RFC", config: {...} }`.
 *
 * Per SAP evidence (rfc_reference.zip, "Send Quality Deviation from D3 to
 * S4HANA.iflw"), RFC has no mid-flow BPMN shape at all -- it is always the
 * flow's own EndEvent -> Receiver messageFlow, exactly like HTTP/SOAP/
 * SFTP/IDoc. There is nothing to compile for an RFC "step" placed in the
 * middle of a component chain, because SAP itself has no such element.
 *
 * Rather than reject this shape outright (`createComponent()` would throw
 * "Unsupported component type: RFC", the exact regression reported --
 * whose only "fix" from a blind retry is deleting RFC support entirely),
 * this function recognizes the intent and rewrites the JSON in place
 * before the rest of `fromJson()` runs:
 *   - the RFC component definition is removed from `components`
 *   - `receiver` is set (or verified consistent) from its config
 *   - the connection into it is repointed to the flow's actual "receiver"
 *     endpoint, and the redundant "-> receiver" edge after it is dropped
 *
 * This is a shape-normalization, not a silent fallback: it still throws on
 * genuine ambiguity rather than guessing --
 *   - more than one RFC component declared (RFC is not a multi-instance,
 *     mid-flow component -- a flow has exactly one receiver),
 *   - an RFC component AND a `receiver` of a different adapter type,
 *   - an RFC component AND a `receiver` of type RFC with DIFFERENT config,
 *   - an RFC component with an outgoing connection to anything other than
 *     "receiver" (RFC is always the flow's terminal step).
 * Each of those throws a specific, actionable error instead of resolving
 * to a guess.
 */
function normalizeRfcComponents(json: IFlowJson): IFlowJson {
    if (!json.components) {
        return json;
    }

    const rfcComponents = json.components.filter(c => c.type === 'RFC');
    if (rfcComponents.length === 0) {
        return json;
    }

    if (rfcComponents.length > 1) {
        throw new Error(
            'Multiple RFC components declared. RFC has no mid-flow representation in SAP Cloud Integration -- ' +
            'it is always the flow\'s own receiver adapter (a flow has exactly one). Declare a single ' +
            '"receiver": { "type": "RFC", "config": {...} } instead.'
        );
    }

    const rfcComponent = rfcComponents[0];
    const rfcId = rfcComponent.id;

    if (json.receiver && json.receiver.type !== 'RFC') {
        throw new Error(
            `Flow declares both an RFC component ("${rfcId}") and a receiver of type "${json.receiver.type}". ` +
            'RFC has no mid-flow representation -- it must be the flow\'s only receiver. Remove one of the two.'
        );
    }

    if (json.receiver && json.receiver.type === 'RFC') {
        // Both declared -- they must agree, otherwise which config should
        // win is ambiguous and must not be silently guessed.
        if (JSON.stringify(rfcComponent.config) !== JSON.stringify(json.receiver.config)) {
            throw new Error(
                `Flow declares both an RFC component ("${rfcId}") and a "receiver" of type RFC with different ` +
                'configuration. RFC has no mid-flow representation -- declare it once, as ' +
                '"receiver": { "type": "RFC", "config": {...} }.'
            );
        }
    }

    const connections = json.connections || [];
    const invalidOutgoing = connections.filter(conn => conn.from === rfcId && conn.to !== 'receiver');
    if (invalidOutgoing.length > 0) {
        throw new Error(
            `RFC component "${rfcId}" has an outgoing connection to "${invalidOutgoing[0].to}", but RFC is ` +
            'always the flow\'s terminal receiver step in SAP Cloud Integration -- nothing can follow it.'
        );
    }

    return {
        ...json,
        components: json.components.filter(c => c !== rfcComponent),
        connections: connections
            .filter(conn => !(conn.from === rfcId && conn.to === 'receiver')) // drop the now-redundant rfc -> receiver edge
            .map(conn => conn.to === rfcId ? { ...conn, to: 'receiver' } : conn),
        receiver: { type: 'RFC', config: rfcComponent.config }
    };
}

export function fromJson(json: IFlowJson): IFlow {
    // Normalize an RFC "component" (a common AI JSON mistake -- see
    // normalizeRfcComponents() doc) into the compiler's real RFC
    // representation before anything else runs.
    json = normalizeRfcComponents(json);

    // Validate required fields
    if (!json.name) {
        throw new Error('IFlow JSON requires name property');
    }

    // Create IFlow
    const flow = new IFlow(json.name);
    if (json.startEventName) flow.startEventName = json.startEventName;
    if (json.endEventName) flow.endEventName = json.endEventName;

    // Component ID mapping (AI IDs → actual Component instances)
    const componentMap = new Map<string, Component>();

    // Technical (XML) ids assigned so far in this flow -- shared across main
    // components, subprocess components, and exception-subprocess components,
    // since all of them land in the same generated .iflw and must not collide
    // (see resolveComponentId() for why this exists / CP-001 root cause).
    const usedComponentIds = new Set<string>();

    // Pre-pass: create Local Integration Process "shells" (id/name only) for
    // every declared subProcess BEFORE any component is created, so a
    // ProcessCall anywhere in this JSON (main components, another
    // subProcess, or an exceptionSubprocess -- matches real evidence, where
    // the ProcessCall lives inside an exception subprocess) can resolve its
    // `processId` against an AI-supplied logical key to the real generated
    // technical process id via resolveProcessCallProcessId(). Components and
    // connections for each subprocess are filled in later, in the "Add
    // subprocesses" section below, reusing these exact shell instances --
    // never constructing a second LocalIntegrationProcess per subDef (that
    // would silently orphan whichever one wasn't the one actually attached
    // to the flow).
    const subProcessShells: LocalIntegrationProcess[] = [];
    const subProcessMap = new Map<string, LocalIntegrationProcess>();
    if (json.subProcesses) {
        for (const subDef of json.subProcesses) {
            const technicalId = subDef.id
                ? ensureUniqueTechnicalName(toXmlTechnicalName(subDef.id, ''), usedComponentIds)
                : undefined;
            const subprocess = new LocalIntegrationProcess(subDef.name, "From Calling Process", {}, technicalId);
            usedComponentIds.add(subprocess.id);
            subProcessShells.push(subprocess);
            subProcessMap.set(subDef.id || subDef.name, subprocess);
        }
    }

    // Set sender adapter
    if (json.sender) {
        const sender = createAdapter(json.sender.type, 'Sender', json.sender.config);
        flow.setSender(sender);
    }

    // Set receiver adapter
    if (json.receiver) {
        const receiver = createAdapter(json.receiver.type, 'Receiver', json.receiver.config);
        flow.setReceiver(receiver);
    }

    // Add components
    if (json.components) {
        for (const compDef of json.components) {
            const resolvedId = resolveComponentId(compDef.id, compDef.type, usedComponentIds);
            const resolvedConfig = resolveProcessCallProcessId(compDef.type, compDef.config, subProcessMap);
            const component = createComponent(compDef.type, resolvedConfig, resolvedId);
            flow.addComponent(component);

            // Store mapping from AI ID to actual component. Keyed by the RAW
            // AI-supplied id (not the sanitized technical id) so connections
            // in the JSON keep resolving by the id the caller actually wrote --
            // sanitization only affects what appears in the generated XML.
            componentMap.set(compDef.id || component.id, component);
        }
    }

    // Add resources (track Groovy resources so declarative GroovyScript components can auto-register or augment cleanly)
    const declaredResourceKeys = new Set<string>();
    const groovyResourcesByName = new Map<string, { resource: GroovyResource; fromJsonResources: boolean; augmented: boolean }>();
    const usedGroovyNames = new Set<string>();

    if (json.resources) {
        // Names of every xsd-type resource actually declared in this JSON --
        // used below to validate a mapping's sourceXsd/targetXsd (if given)
        // really are packaged, per the explicit requirement that a Message
        // Mapping must never reference a schema that isn't in the ZIP.
        const declaredXsdNames = new Set(
            json.resources.filter(r => r.type === 'xsd').map(r => r.name)
        );
        // Content of every xsd-type resource, keyed by name -- used to
        // validate that a mapping's fieldMappings only reference fields that
        // actually exist in the real schema (see resolveMappingFieldRules).
        const xsdContentByName = new Map(
            json.resources.filter(r => r.type === 'xsd').map(r => [r.name, r.content] as const)
        );

        for (const resDef of json.resources) {
            const resKey = `${resDef.type}:${resDef.name}`;
            if (declaredResourceKeys.has(resKey)) {
                throw new Error(`Duplicate resource "${resDef.type}/${resDef.name}" declared in resources[]`);
            }
            declaredResourceKeys.add(resKey);

            let resource;

            switch (resDef.type) {
                case 'groovy': {
                    const groovyRes = new GroovyResource(resDef.name, resDef.content);
                    groovyResourcesByName.set(resDef.name, { resource: groovyRes, fromJsonResources: true, augmented: false });
                    usedGroovyNames.add(resDef.name);
                    resource = groovyRes;
                    break;
                }
                case 'mapping': {
                    const sourceSchema = resolveMappingSchemaRef('sourceXsd', 'sourceRootElement', resDef, declaredXsdNames);
                    const targetSchema = resolveMappingSchemaRef('targetXsd', 'targetRootElement', resDef, declaredXsdNames);
                    const fieldMappings = resolveMappingFieldRules(resDef, sourceSchema, targetSchema, xsdContentByName);
                    resource = new MappingResource(resDef.name, resDef.content, undefined, sourceSchema, targetSchema, fieldMappings);
                    break;
                }
                case 'xsd':
                    resource = new XsdResource(resDef.name, resDef.content);
                    break;
                case 'xslt':
                    resource = new XsltResource(resDef.name, resDef.content);
                    break;
                default:
                    throw new Error(`Unsupported resource type: ${resDef.type}`);
            }

            if (resDef.type !== 'groovy') {
                flow.addResource(resource);
            }
        }
    }

    // Add subprocesses (reusing the shells created in the pre-pass above --
    // see the comment there for why a second `new LocalIntegrationProcess`
    // per subDef must never happen)
    if (json.subProcesses) {
        json.subProcesses.forEach((subDef, index) => {
            const subprocess = subProcessShells[index];

            // Add subprocess components
            if (subDef.components) {
                for (const compDef of subDef.components) {
                    const resolvedId = resolveComponentId(compDef.id, compDef.type, usedComponentIds);
                    const resolvedConfig = resolveProcessCallProcessId(compDef.type, compDef.config, subProcessMap);
                    const component = createComponent(compDef.type, resolvedConfig, resolvedId);
                    subprocess.addComponent(component);

                    componentMap.set(compDef.id || component.id, component);
                }
            }

            // Add subprocess connections
            if (subDef.connections) {
                for (const conn of subDef.connections) {
                    const fromComp = componentMap.get(conn.from);
                    const toComp = componentMap.get(conn.to);

                    if (fromComp && toComp) {
                        subprocess.connect(fromComp, toComp);
                    }
                }
            }

            flow.addSubProcess(subprocess);
        });
    }

    // Add exception subprocesses
    if (json.exceptionSubprocesses) {
        for (const exDef of json.exceptionSubprocesses) {
            const exSubprocess = new ExceptionSubprocess(exDef.name);

            // Add exception subprocess components. Note: real SAP evidence
            // (process_direct_reference.zip) shows a ProcessCall to a Local
            // Integration Process is typically placed HERE, inside an
            // exception subprocess -- so this resolution step matters just
            // as much as the main-components one above.
            if (exDef.components) {
                for (const compDef of exDef.components) {
                    const resolvedId = resolveComponentId(compDef.id, compDef.type, usedComponentIds);
                    const resolvedConfig = resolveProcessCallProcessId(compDef.type, compDef.config, subProcessMap);
                    const component = createComponent(compDef.type, resolvedConfig, resolvedId);
                    exSubprocess.addComponent(component);

                    componentMap.set(compDef.id || component.id, component);
                }
            }

            // Add exception subprocess connections
            if (exDef.connections) {
                for (const conn of exDef.connections) {
                    const fromComp = componentMap.get(conn.from);
                    const toComp = componentMap.get(conn.to);

                    if (fromComp && toComp) {
                        exSubprocess.connect(fromComp, toComp);
                    }
                }
            }

            flow.addExceptionSubprocess(exSubprocess);
        }
    }

    // Resolve Groovy resources: preserve explicit resources[], augment when
    // requested, auto-generate when declarative options are used, and prevent
    // silent filename collisions when multiple GroovyScript steps auto-generate.
    const nextUniqueGroovyName = (desiredName: string): string => {
        const base = desiredName.replace(/\.groovy$/, '');
        const uniqueBase = ensureUniqueTechnicalName(base, new Set(Array.from(usedGroovyNames).map(n => n.replace(/\.groovy$/, ''))));
        const uniqueFull = `${uniqueBase}.groovy`;
        usedGroovyNames.add(uniqueFull);
        return uniqueFull;
    };

    const allGroovySteps: GroovyScript[] = [
        ...flow.getComponents(),
        ...flow.getSubProcesses().flatMap(sp => sp.getComponents()),
        ...flow.getExceptionSubprocesses().flatMap(ex => ex.getComponents())
    ].filter((c): c is GroovyScript => c instanceof GroovyScript);

    for (const step of allGroovySteps) {
        if (!step.hasScriptGenerationConfig()) {
            continue;
        }
        const scriptName = step.getScriptName();
        const existing = groovyResourcesByName.get(scriptName);

        if (existing) {
            if (existing.fromJsonResources) {
                if (step.scriptContent !== undefined) {
                    throw new Error(
                        `GroovyScript "${step.id}" specifies inline scriptContent, which conflicts with ` +
                        `declared resource "${scriptName}" in resources[]`
                    );
                }
                const cfg = step.scriptConfig!;
                if (cfg.inputValidation || cfg.responseProcessing) {
                    const uniqueName = nextUniqueGroovyName(scriptName);
                    step.setScriptName(uniqueName);
                    const generated = step.generateScript()!;
                    groovyResourcesByName.set(uniqueName, {
                        resource: new GroovyResource(uniqueName, generated),
                        fromJsonResources: false,
                        augmented: true
                    });
                } else if (!existing.augmented) {
                    const augmentedContent = augmentGroovyScriptWithMpl(existing.resource.getContent(), cfg);
                    existing.resource = new GroovyResource(existing.resource.name, augmentedContent);
                    existing.augmented = true;
                } else {
                    const uniqueName = nextUniqueGroovyName(scriptName);
                    step.setScriptName(uniqueName);
                    const augmentedContent = augmentGroovyScriptWithMpl(existing.resource.getContent(), cfg);
                    groovyResourcesByName.set(uniqueName, {
                        resource: new GroovyResource(uniqueName, augmentedContent),
                        fromJsonResources: false,
                        augmented: true
                    });
                }
            } else {
                // Another GroovyScript already auto-generated this filename; disambiguate
                const uniqueName = nextUniqueGroovyName(scriptName);
                step.setScriptName(uniqueName);
                const generated = step.generateScript()!;
                groovyResourcesByName.set(uniqueName, {
                    resource: new GroovyResource(uniqueName, generated),
                    fromJsonResources: false,
                    augmented: true
                });
            }
        } else {
            usedGroovyNames.add(scriptName);
            const generated = step.generateScript()!;
            groovyResourcesByName.set(scriptName, {
                resource: new GroovyResource(scriptName, generated),
                fromJsonResources: false,
                augmented: true
            });
        }
    }

    for (const entry of groovyResourcesByName.values()) {
        flow.addResource(entry.resource);
    }

    // Add connections
    if (json.connections) {
        for (const conn of json.connections) {
            const isStartSource = conn.from === 'StartEvent' || (conn.from === 'sender' && !componentMap.has('sender'));
            const isEndTarget = conn.to === 'EndEvent' || (conn.to === 'receiver' && !componentMap.has('receiver'));

            if (isStartSource) {
                if (!isEndTarget) {
                    const toComp = componentMap.get(conn.to);
                    if (toComp) {
                        flow.connectFromStart(toComp);
                    }
                }
                continue;
            }

            if (isEndTarget) {
                const fromComp = componentMap.get(conn.from);
                if (!fromComp) {
                    throw new Error(`Connection source component not found: ${conn.from}`);
                }
                flow.connectToEnd(fromComp);
                continue;
            }

            const fromComp = componentMap.get(conn.from);
            const toComp = componentMap.get(conn.to);

            if (!fromComp) {
                throw new Error(`Connection source component not found: ${conn.from}`);
            }
            if (!toComp) {
                throw new Error(`Connection target component not found: ${conn.to}`);
            }

            flow.connect(fromComp, toComp);
        }
    }

    // Store canonical ID mapping for validation
    flow.setCanonicalIdMap(componentMap);

    return flow;
}
