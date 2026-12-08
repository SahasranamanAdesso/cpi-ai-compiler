/**
 * GroovyScriptGenerator - Reusable SAP CPI Groovy script generation and
 * Message Processing Log (MPL) custom header instrumentation.
 *
 * Evidence source: Russhard_CurrencyConverter.zip
 *   - script1.groovy: CamelHttpQuery parsing, URL decoding, required query
 *     parameter validation, exchange property & Camel header assignment,
 *     error/errorMessage tracking, and null-safe MPL custom header logging
 *     via `messageLogFactory.getMessageLog(message)` +
 *     `messageLog.addCustomHeaderProperty(name, value)`.
 *   - script2.groovy: streaming JSON parsing (`message.getBody(java.io.Reader)`
 *     + `JsonSlurper`), downstream response validation, exchange property
 *     reads, `BigDecimal` (`MathContext.DECIMAL128`) numeric math,
 *     `JsonOutput.toJson(...)` output, `success`/`error`/`errorMessage`
 *     indicators, and null-safe MPL custom header logging.
 *
 * Importantly, SAP CPI distinguishes three independent data stores:
 *   1. Camel message headers (`message.setHeader` / `message.getHeader`)
 *   2. Exchange properties (`message.setProperty` / `message.getProperty`)
 *   3. MPL Custom Headers (`messageLog.addCustomHeaderProperty` — shown under
 *      Monitor -> Integrations and APIs -> Message Processing Logs -> Properties
 *      -> Custom Headers)
 *
 * All three are modeled and preserved independently here.
 */

export type GroovyValueSource =
    | 'property'
    | 'header'
    | 'constant'
    | 'body'
    | 'expression';

export interface MplCustomHeaderConfig {
    /** Custom header name recorded in SAP CPI Message Processing Log. */
    name: string;
    /** Where to read the value from (defaults to 'constant' when `value` is given without `source`, else 'property'). */
    source?: GroovyValueSource;
    /** Header or exchange property key when source is 'header' or 'property' (defaults to `name`). */
    key?: string;
    /** Literal value (for 'constant'), raw Groovy expression (for 'expression'), or fallback when absent. */
    value?: string;
    /** Fallback value when the resolved header/property/body is null (default: ""). */
    defaultValue?: string;
}

export type MplCustomHeaderInput =
    | Array<string | MplCustomHeaderConfig>
    | Record<string, string>;

export interface GroovyAssignmentConfig {
    /** Target Camel header or exchange property name. */
    name: string;
    /** Source store (defaults to 'constant' when `value` is given without `source`, else 'property'). */
    source?: GroovyValueSource;
    /** Key in source store (defaults to `name`). */
    key?: string;
    /** Literal string value or expression. */
    value?: string;
    /** Fallback value if source resolves to null (default: ""). */
    defaultValue?: string;
}

export type GroovyAssignmentInput =
    | Array<GroovyAssignmentConfig>
    | Record<string, string>;

export interface GroovyInputValidationConfig {
    /** Camel header containing query string (default: "CamelHttpQuery"). */
    sourceHeader?: string;
    /** Query parameter names that must be present (and non-empty if rejectEmpty !== false). */
    requiredParams: string[];
    /** Optional query parameter names to extract/URL-decode without failing if absent. */
    optionalParams?: string[];
    /** Whether to URL-decode parameter keys and values using UTF-8 (default: true). */
    urlDecode?: boolean;
    /** Reject empty/whitespace-only values for requiredParams (default: true). */
    rejectEmpty?: boolean;
    /** Store extracted parameters as Camel message headers (default: true). */
    setHeaders?: boolean | string[];
    /** Store extracted parameters as exchange properties (default: true). */
    setProperties?: boolean | string[];
    /** Exchange property name for boolean-string error flag (default: "error"). */
    errorProperty?: string;
    /** Exchange property name for error details (default: "errorMessage"). */
    errorMessageProperty?: string;
    /** Optional success indicator header/property name (e.g. "success" -> "true"/"false"). */
    successIndicator?: string;
    /** Record extracted params + error + errorMessage in MPL custom headers (default: true). */
    logToMpl?: boolean;
    /** Additional MPL custom headers to record alongside the validated fields. */
    mplCustomHeaders?: MplCustomHeaderInput;
}

export interface GroovyOperandRef {
    /** Where to read the numeric operand from. */
    source: 'property' | 'header' | 'responseField' | 'variable' | 'constant' | 'auto';
    /** Property name, header name, dot-path inside parsed JSON response, Groovy variable, or numeric literal. */
    key: string;
}

export interface GroovyResponseMapLookup {
    /** Groovy local variable name that receives the looked-up value. */
    variableName: string;
    /** Field in parsed JSON response map holding the lookup dictionary (e.g. "rates"). */
    responseMapField: string;
    /** Exchange property (or header if keySource="header") holding the lookup key (e.g. "currencySource"). */
    keyProperty: string;
    /** Whether keyProperty comes from exchange property (default, falls back to header) or Camel header. */
    keySource?: 'property' | 'header';
    /** Uppercase the key before lookup (default: false). */
    caseInsensitive?: boolean;
    /** Optional response field holding a base key that maps to BigDecimal.ONE (e.g. "base_code"). */
    baseField?: string;
    /** When true, if the lookup key equals `baseField`, resolve to BigDecimal.ONE instead of looking up in `responseMapField`. */
    defaultToOneWhenMatchesBase?: boolean;
    /** Error type string when the looked-up key is missing (default: "unsupported-code"). */
    notFoundErrorType?: string;
}

export interface GroovyCalculationConfig {
    /** Output JSON field (and Groovy local variable) name. */
    outputField: string;
    /** BigDecimal arithmetic operation. */
    operation: 'multiply' | 'divide' | 'add' | 'subtract';
    /** Left operand. */
    left: GroovyOperandRef;
    /** Right operand. */
    right: GroovyOperandRef;
    /** Error type string if an operand cannot be parsed as BigDecimal (default: "invalid-amount"). */
    invalidNumberErrorType?: string;
}

export interface GroovyResponseOutputField {
    /** Field name in the emitted JSON body. */
    outputField: string;
    /** Source for the field value. */
    source: 'property' | 'header' | 'responseField' | 'variable' | 'constant';
    /** Key/path/variable/literal value. */
    key: string;
}

export interface GroovyResponseProcessingConfig {
    /** Read body via java.io.Reader + JsonSlurper to avoid SAP CPI String-body warning (default: true). */
    parseJsonAsReader?: boolean;
    /** Validate a status field on the parsed JSON object. */
    statusCheck?: {
        field: string;
        successValue?: string;
        errorValue?: string;
        errorDetailField?: string;
    };
    /** Exchange properties that must be non-empty before processing. */
    requiredProperties?: string[];
    /** Optional dictionary lookups inside the parsed JSON response. */
    mapLookups?: GroovyResponseMapLookup[];
    /** Optional BigDecimal calculations using MathContext.DECIMAL128. */
    calculations?: GroovyCalculationConfig[];
    /** Explicit output JSON fields on success; if omitted, forwards parsed JSON (plus calculated fields). */
    outputFields?: GroovyResponseOutputField[];
    /** Exchange property name for error flag (default: "error"). */
    errorProperty?: string;
    /** Exchange property name for error message/type (default: "errorMessage"). */
    errorMessageProperty?: string;
    /** Camel header name for success flag (default: "success"). */
    successHeader?: string;
    /** Content-Type header set on response (default: "application/json"). */
    responseContentType?: string;
    /** Format of error JSON body when error occurs (default: "errorType" -> {"result":"error","error-type":...}). */
    errorBodyFormat?: 'errorType' | 'message';
    /** Record success, error, errorMessage in MPL custom headers (default: true). */
    logToMpl?: boolean;
    /** Additional MPL custom headers to record. */
    mplCustomHeaders?: MplCustomHeaderInput;
}

export interface GroovyScriptGenerationOptions {
    /** MPL custom headers to record via messageLogFactory.getMessageLog(message). */
    mplCustomHeaders?: MplCustomHeaderInput;
    /** Camel message headers to set independently via message.setHeader(). */
    setHeaders?: GroovyAssignmentInput;
    /** Exchange properties to set independently via message.setProperty(). */
    setProperties?: GroovyAssignmentInput;
    /** Reusable HTTP query/input validation generator (modeled after script1.groovy). */
    inputValidation?: GroovyInputValidationConfig;
    /** Reusable downstream JSON response processor generator (modeled after script2.groovy). */
    responseProcessing?: GroovyResponseProcessingConfig;
}

export interface NormalizedMplHeader {
    name: string;
    source: GroovyValueSource | 'auto';
    key: string;
    value?: string;
    defaultValue: string;
}

const VALID_SOURCES: readonly GroovyValueSource[] = ['property', 'header', 'constant', 'body', 'expression'];

/** Escapes a Java/Groovy double-quoted string literal safely (including `$` to prevent unintended GString interpolation). */
export function escapeGroovyString(value: string): string {
    return value
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\$/g, '\\$');
}

function parseTemplateExpression(raw: string): { source: GroovyValueSource; key: string } | undefined {
    const trimmed = raw.trim();
    const headerMatch = trimmed.match(/^\$\{header\.([^}]+)\}$/);
    if (headerMatch) {
        return { source: 'header', key: headerMatch[1].trim() };
    }
    const propMatch = trimmed.match(/^\$\{property\.([^}]+)\}$/);
    if (propMatch) {
        return { source: 'property', key: propMatch[1].trim() };
    }
    if (trimmed === '${body}' || trimmed === '${in.body}') {
        return { source: 'body', key: '' };
    }
    return undefined;
}

/**
 * Normalizes `mplCustomHeaders` from shorthand string[], `{ name: value }` object,
 * or full `MplCustomHeaderConfig[]` into a uniform validated list.
 */
export function normalizeMplCustomHeaders(input: MplCustomHeaderInput | undefined): NormalizedMplHeader[] {
    if (input === undefined) {
        return [];
    }

    const items: Array<string | MplCustomHeaderConfig> = Array.isArray(input)
        ? input
        : (input && typeof input === 'object')
            ? Object.entries(input).map(([name, val]) => {
                const expr = typeof val === 'string' ? parseTemplateExpression(val) : undefined;
                if (expr) {
                    return { name, source: expr.source, key: expr.key };
                }
                return { name, source: 'constant' as const, value: val === undefined || val === null ? '' : String(val) };
            })
            : (() => {
                throw new Error('mplCustomHeaders must be an array of header names/configs or a { name: value } object');
            })();

    return items.map((item, idx) => {
        if (typeof item === 'string') {
            const name = item.trim();
            if (!name) {
                throw new Error(`mplCustomHeaders[${idx}] must be a non-empty header name`);
            }
            return {
                name,
                source: 'auto',
                key: name,
                defaultValue: ''
            };
        }

        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.trim() === '') {
            throw new Error(`mplCustomHeaders[${idx}] requires a non-empty string "name"`);
        }

        const name = item.name.trim();
        let source: GroovyValueSource | 'auto';
        if (item.source !== undefined) {
            if (!VALID_SOURCES.includes(item.source)) {
                throw new Error(
                    `Invalid source ${JSON.stringify(item.source)} for MPL custom header "${name}". ` +
                    `Supported sources: ${VALID_SOURCES.join(', ')}.`
                );
            }
            source = item.source;
        } else if (item.value !== undefined && item.key === undefined) {
            const expr = parseTemplateExpression(String(item.value));
            if (expr) {
                return {
                    name,
                    source: expr.source,
                    key: expr.key,
                    defaultValue: item.defaultValue ?? ''
                };
            }
            source = 'constant';
        } else if (item.key !== undefined) {
            source = 'property';
        } else {
            source = 'auto';
        }

        return {
            name,
            source,
            key: (item.key ?? name).trim(),
            value: item.value !== undefined ? String(item.value) : undefined,
            defaultValue: item.defaultValue ?? ''
        };
    });
}

/**
 * Normalizes `setHeaders` / `setProperties` from array or object into a validated list.
 */
export function normalizeGroovyAssignments(input: GroovyAssignmentInput | undefined, field: string): NormalizedMplHeader[] {
    if (input === undefined) {
        return [];
    }

    const items: GroovyAssignmentConfig[] = Array.isArray(input)
        ? input
        : (input && typeof input === 'object')
            ? Object.entries(input).map(([name, val]) => {
                const expr = typeof val === 'string' ? parseTemplateExpression(val) : undefined;
                if (expr) {
                    return { name, source: expr.source, key: expr.key };
                }
                return { name, source: 'constant' as const, value: val === undefined || val === null ? '' : String(val) };
            })
            : (() => {
                throw new Error(`${field} must be an array of { name, ... } objects or a { name: value } map`);
            })();

    return items.map((item, idx) => {
        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.trim() === '') {
            throw new Error(`${field}[${idx}] requires a non-empty string "name"`);
        }
        const name = item.name.trim();
        let source: GroovyValueSource;
        if (item.source !== undefined) {
            if (!VALID_SOURCES.includes(item.source)) {
                throw new Error(
                    `Invalid source ${JSON.stringify(item.source)} for ${field} "${name}". ` +
                    `Supported sources: ${VALID_SOURCES.join(', ')}.`
                );
            }
            source = item.source;
        } else if (item.value !== undefined) {
            const expr = parseTemplateExpression(String(item.value));
            if (expr) {
                return {
                    name,
                    source: expr.source,
                    key: expr.key,
                    defaultValue: item.defaultValue ?? ''
                };
            }
            source = 'constant';
        } else {
            source = 'property';
        }

        return {
            name,
            source,
            key: (item.key ?? name).trim(),
            value: item.value !== undefined ? String(item.value) : undefined,
            defaultValue: item.defaultValue ?? ''
        };
    });
}

function normalizeOperandRef(raw: any, knownLookupVars: Set<string>): GroovyOperandRef | undefined {
    if (raw === undefined || raw === null) {
        return undefined;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) {
            return undefined;
        }
        const tpl = parseTemplateExpression(trimmed);
        if (tpl && (tpl.source === 'header' || tpl.source === 'property')) {
            return { source: tpl.source, key: tpl.key };
        }
        if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
            return { source: 'constant', key: trimmed };
        }
        const cleanVar = trimmed.replace(/[^A-Za-z0-9_]/g, '');
        if (knownLookupVars.has(cleanVar)) {
            return { source: 'variable', key: cleanVar };
        }
        return { source: 'auto', key: trimmed };
    }
    if (typeof raw === 'object' && raw.key !== undefined) {
        const source = raw.source || 'property';
        return { source, key: String(raw.key).trim() };
    }
    return undefined;
}

function parseSimpleBinaryExpression(expr: string, knownLookupVars: Set<string>): {
    operation: GroovyCalculationConfig['operation'];
    left: GroovyOperandRef;
    right: GroovyOperandRef;
} | undefined {
    const match = expr.trim().match(/^(.+?)\s*([*/+-])\s*(.+)$/);
    if (!match) {
        return undefined;
    }
    const opMap: Record<string, GroovyCalculationConfig['operation']> = {
        '*': 'multiply',
        '/': 'divide',
        '+': 'add',
        '-': 'subtract'
    };
    const left = normalizeOperandRef(match[1], knownLookupVars);
    const right = normalizeOperandRef(match[3], knownLookupVars);
    if (!left || !right) {
        return undefined;
    }
    return { operation: opMap[match[2]], left, right };
}

/**
 * Normalizes LLM shorthand variants inside `responseProcessing` (e.g. `targetProperty`,
 * `sourceField`/`keyExpression`, `field1`/`field2`, binary `expression`, or string `outputFields`)
 * into canonical `GroovyResponseProcessingConfig` structures before validation and code generation.
 */
export function normalizeResponseProcessingConfig(raw: GroovyResponseProcessingConfig): GroovyResponseProcessingConfig {
    if (!raw || typeof raw !== 'object') {
        return raw;
    }

    const rawLookups = Array.isArray(raw.mapLookups) ? raw.mapLookups : undefined;
    const normalizedLookups: GroovyResponseMapLookup[] | undefined = rawLookups?.map((entry: any) => {
        if (!entry || typeof entry !== 'object') {
            return entry;
        }
        const variableName = String(entry.variableName ?? entry.targetProperty ?? entry.name ?? '').trim();
        const responseMapField = String(entry.responseMapField ?? entry.sourceField ?? entry.mapField ?? '').trim();
        let keyProperty = entry.keyProperty !== undefined ? String(entry.keyProperty).trim() : '';
        let keySource: 'property' | 'header' | undefined = entry.keySource;

        if (!keyProperty && typeof entry.keyExpression === 'string') {
            const expr = parseTemplateExpression(entry.keyExpression);
            if (expr && (expr.source === 'header' || expr.source === 'property')) {
                keyProperty = expr.key;
                keySource = expr.source;
            } else {
                keyProperty = entry.keyExpression.trim();
            }
        }

        return {
            ...entry,
            variableName,
            responseMapField,
            keyProperty,
            ...(keySource ? { keySource } : {})
        };
    });

    const knownLookupVars = new Set(
        (normalizedLookups || []).map(l => l.variableName).filter(Boolean)
    );

    const rawCalcs = Array.isArray(raw.calculations) ? raw.calculations : undefined;
    const normalizedCalcs: GroovyCalculationConfig[] | undefined = rawCalcs?.map((entry: any) => {
        if (!entry || typeof entry !== 'object') {
            return entry;
        }
        const outputField = String(entry.outputField ?? entry.targetProperty ?? entry.name ?? '').trim();
        let operation = entry.operation ?? entry.op;
        let left = normalizeOperandRef(entry.left ?? entry.field1, knownLookupVars);
        let right = normalizeOperandRef(entry.right ?? entry.field2, knownLookupVars);

        if ((!operation || !left || !right) && typeof entry.expression === 'string') {
            const parsed = parseSimpleBinaryExpression(entry.expression, knownLookupVars);
            if (parsed) {
                operation = operation || parsed.operation;
                left = left || parsed.left;
                right = right || parsed.right;
            }
        }

        return {
            ...entry,
            outputField,
            operation,
            left: left as GroovyOperandRef,
            right: right as GroovyOperandRef
        };
    });

    const rawOutputs = Array.isArray(raw.outputFields) ? raw.outputFields : undefined;
    const normalizedOutputs: GroovyResponseOutputField[] | undefined = rawOutputs?.map((entry: any) => {
        if (typeof entry === 'string') {
            const k = entry.trim();
            return { outputField: k, source: 'variable' as const, key: k };
        }
        if (entry && typeof entry === 'object' && entry.outputField === undefined && typeof entry.name === 'string') {
            return { ...entry, outputField: entry.name };
        }
        return entry;
    });

    return {
        ...raw,
        ...(normalizedLookups !== undefined ? { mapLookups: normalizedLookups } : {}),
        ...(normalizedCalcs !== undefined ? { calculations: normalizedCalcs } : {}),
        ...(normalizedOutputs !== undefined ? { outputFields: normalizedOutputs } : {})
    };
}

/**
 * Validates Groovy generation options eagerly so invalid schemas fail fast
 * in `fromJson()` / `createComponent()` / `GroovyScript`.
 */
export function validateGroovyGenerationOptions(options: GroovyScriptGenerationOptions): void {
    normalizeMplCustomHeaders(options.mplCustomHeaders);
    normalizeGroovyAssignments(options.setHeaders, 'setHeaders');
    normalizeGroovyAssignments(options.setProperties, 'setProperties');

    if (options.inputValidation !== undefined) {
        const iv = options.inputValidation;
        if (!iv || typeof iv !== 'object') {
            throw new Error('inputValidation must be an object');
        }
        if (!Array.isArray(iv.requiredParams)) {
            throw new Error('inputValidation requires a "requiredParams" array of parameter names');
        }
        iv.requiredParams.forEach((p, idx) => {
            if (typeof p !== 'string' || p.trim() === '') {
                throw new Error(`inputValidation.requiredParams[${idx}] must be a non-empty string`);
            }
        });
        if (iv.optionalParams !== undefined) {
            if (!Array.isArray(iv.optionalParams)) {
                throw new Error('inputValidation.optionalParams must be an array of parameter names');
            }
            iv.optionalParams.forEach((p, idx) => {
                if (typeof p !== 'string' || p.trim() === '') {
                    throw new Error(`inputValidation.optionalParams[${idx}] must be a non-empty string`);
                }
            });
        }
        normalizeMplCustomHeaders(iv.mplCustomHeaders);
    }

    if (options.responseProcessing !== undefined) {
        if (!options.responseProcessing || typeof options.responseProcessing !== 'object') {
            throw new Error('responseProcessing must be an object');
        }
        const rp = normalizeResponseProcessingConfig(options.responseProcessing);
        if (rp.requiredProperties !== undefined && !Array.isArray(rp.requiredProperties)) {
            throw new Error('responseProcessing.requiredProperties must be an array of strings');
        }
        if (rp.mapLookups !== undefined) {
            if (!Array.isArray(rp.mapLookups)) {
                throw new Error('responseProcessing.mapLookups must be an array');
            }
            rp.mapLookups.forEach((lookup, idx) => {
                if (!lookup?.variableName || !lookup?.responseMapField || !lookup?.keyProperty) {
                    throw new Error(`responseProcessing.mapLookups[${idx}] requires variableName, responseMapField, and keyProperty`);
                }
            });
        }
        if (rp.calculations !== undefined) {
            if (!Array.isArray(rp.calculations)) {
                throw new Error('responseProcessing.calculations must be an array');
            }
            rp.calculations.forEach((calc, idx) => {
                if (!calc.outputField || typeof calc.outputField !== 'string') {
                    throw new Error(`responseProcessing.calculations[${idx}] requires outputField`);
                }
                if (!['multiply', 'divide', 'add', 'subtract'].includes(calc.operation)) {
                    throw new Error(`responseProcessing.calculations[${idx}] has unsupported operation: ${calc.operation}`);
                }
                if (!calc.left?.key || !calc.right?.key) {
                    throw new Error(`responseProcessing.calculations[${idx}] requires left and right operands with key`);
                }
            });
        }
        normalizeMplCustomHeaders(rp.mplCustomHeaders);
    }
}

function groovyValueExpression(spec: NormalizedMplHeader): string {
    const fallback = `"${escapeGroovyString(spec.defaultValue)}"`;
    const quotedKey = `"${escapeGroovyString(spec.key)}"`;

    switch (spec.source) {
        case 'constant':
            return `"${escapeGroovyString(spec.value ?? spec.defaultValue)}"`;
        case 'header':
            return `(message.getHeader(${quotedKey}, String)?.toString() ?: ${fallback})`;
        case 'property':
            return `(message.getProperty(${quotedKey})?.toString() ?: ${fallback})`;
        case 'body':
            return `(message.getBody(String.class)?.toString() ?: ${fallback})`;
        case 'expression':
            return `((${spec.value ?? fallback})?.toString() ?: ${fallback})`;
        case 'auto':
            return `(message.getProperty(${quotedKey})?.toString() ?: message.getHeader(${quotedKey}, String)?.toString() ?: ${fallback})`;
    }
}

/**
 * Generates the null-safe SAP CPI MPL custom header logging snippet:
 *   def messageLog = messageLogFactory.getMessageLog(message)
 *   if (messageLog != null) {
 *       messageLog.addCustomHeaderProperty("...", ...)
 *   }
 */
export function buildMplLoggingSnippet(headers: NormalizedMplHeader[], indent: string = '    '): string {
    if (headers.length === 0) {
        return '';
    }
    const lines: string[] = [
        `${indent}def messageLog = messageLogFactory.getMessageLog(message)`,
        `${indent}if (messageLog != null) {`
    ];
    for (const h of headers) {
        const expr = groovyValueExpression(h);
        lines.push(`${indent}    messageLog.addCustomHeaderProperty("${escapeGroovyString(h.name)}", ${expr})`);
    }
    lines.push(`${indent}}`);
    return lines.join('\n');
}

function buildAssignmentsSnippet(
    headers: NormalizedMplHeader[],
    props: NormalizedMplHeader[],
    indent: string = '    '
): string[] {
    const lines: string[] = [];
    for (const h of headers) {
        lines.push(`${indent}message.setHeader("${escapeGroovyString(h.name)}", ${groovyValueExpression(h)})`);
    }
    for (const p of props) {
        lines.push(`${indent}message.setProperty("${escapeGroovyString(p.name)}", ${groovyValueExpression(p)})`);
    }
    return lines;
}

/**
 * Generates a reusable Groovy script implementing query-parameter input validation,
 * URL decoding, header/property assignment, error tracking, and MPL custom header logging
 * (generalized from Russhard_CurrencyConverter/script1.groovy).
 */
function generateInputValidationScript(
    config: GroovyInputValidationConfig,
    extraHeaders: NormalizedMplHeader[],
    extraProps: NormalizedMplHeader[],
    extraMplHeaders: NormalizedMplHeader[]
): string {
    const sourceHeader = config.sourceHeader || 'CamelHttpQuery';
    const requiredParams = config.requiredParams.map(p => p.trim());
    const extraArrayHeaders = Array.isArray(config.setHeaders) ? config.setHeaders.map(p => String(p).trim()).filter(Boolean) : [];
    const extraArrayProps = Array.isArray(config.setProperties) ? config.setProperties.map(p => String(p).trim()).filter(Boolean) : [];
    const optionalParams = (config.optionalParams || []).map(p => p.trim());
    const allParams = Array.from(new Set([...requiredParams, ...optionalParams, ...extraArrayHeaders, ...extraArrayProps]));
    const urlDecode = config.urlDecode !== false;
    const rejectEmpty = config.rejectEmpty !== false;
    const writeHeaders = config.setHeaders !== false;
    const writeProperties = config.setProperties !== false;
    const errorProp = config.errorProperty || 'error';
    const errorMsgProp = config.errorMessageProperty || 'errorMessage';
    const logToMpl = config.logToMpl !== false;

    const requiredListLiteral = `[${requiredParams.map(p => `"${escapeGroovyString(p)}"`).join(', ')}]`;
    const allListLiteral = `[${allParams.map(p => `"${escapeGroovyString(p)}"`).join(', ')}]`;

    const autoLoggedNames = logToMpl
        ? new Set<string>([...allParams, errorProp, errorMsgProp, ...(config.successIndicator ? [config.successIndicator] : [])])
        : new Set<string>();
    const seenMplNames = new Set<string>();
    const combinedMpl = [
        ...normalizeMplCustomHeaders(config.mplCustomHeaders),
        ...extraMplHeaders
    ].filter(h => {
        if (h.source === 'auto' && autoLoggedNames.has(h.name)) {
            return false;
        }
        if (seenMplNames.has(h.name)) {
            return false;
        }
        seenMplNames.add(h.name);
        return true;
    });

    const lines: string[] = [
        'import com.sap.gateway.ip.core.customdev.util.Message'
    ];
    if (urlDecode) {
        lines.push('import java.net.URLDecoder');
    }
    lines.push('');
    lines.push('def Message processData(Message message) {');
    lines.push(`    List<String> required = ${requiredListLiteral}`);
    lines.push(`    List<String> allParams = ${allListLiteral}`);
    lines.push('    Map<String, String> params = [:]');
    lines.push('    List<String> errors = []');
    lines.push('');
    lines.push(`    String query = message.getHeader("${escapeGroovyString(sourceHeader)}", String)`);
    lines.push('');
    lines.push('    if (query == null || query.trim().isEmpty()) {');
    lines.push(`        errors << "${escapeGroovyString(sourceHeader)} is missing or empty"`);
    lines.push('    } else {');
    lines.push('        query = query.trim()');
    lines.push('        if (query.startsWith("?")) {');
    lines.push('            query = query.substring(1)');
    lines.push('        }');
    lines.push('');
    lines.push('        try {');
    lines.push('            query.split("&").each { String pair ->');
    lines.push('                if (!pair.isEmpty()) {');
    lines.push('                    int equalsAt = pair.indexOf("=")');
    lines.push('                    String rawKey = equalsAt >= 0 ? pair.substring(0, equalsAt) : pair');
    lines.push('                    String rawValue = equalsAt >= 0 ? pair.substring(equalsAt + 1) : ""');
    if (urlDecode) {
        lines.push('                    String key = URLDecoder.decode(rawKey, "UTF-8")');
        lines.push('                    String value = URLDecoder.decode(rawValue, "UTF-8")');
    } else {
        lines.push('                    String key = rawKey');
        lines.push('                    String value = rawValue');
    }
    lines.push('                    params[key] = value');
    lines.push('                }');
    lines.push('            }');
    lines.push('        } catch (IllegalArgumentException e) {');
    lines.push(`            errors << "${escapeGroovyString(sourceHeader)} contains invalid URL encoding"`);
    lines.push('        }');
    lines.push('');
    lines.push('        required.each { String name ->');
    lines.push('            String value = params[name]');
    if (rejectEmpty) {
        lines.push('            if (value == null || value.trim().isEmpty()) {');
    } else {
        lines.push('            if (value == null) {');
    }
    lines.push('                errors << "Missing or empty query parameter: ${name}"');
    lines.push('            }');
    lines.push('        }');
    lines.push('    }');
    lines.push('');

    if (writeProperties || writeHeaders) {
        lines.push('    // Set values even when invalid, using empty strings for missing parameters.');
        lines.push('    allParams.each { String name ->');
        lines.push('        String value = params[name] ?: ""');
        if (writeProperties) {
            lines.push('        message.setProperty(name, value)');
        }
        if (writeHeaders) {
            lines.push('        message.setHeader(name, value)');
        }
        lines.push('    }');
        lines.push('');
    }

    lines.push('    String error = errors.isEmpty() ? "false" : "true"');
    lines.push('    String errorMessage = errors.join("; ")');
    if (config.successIndicator) {
        lines.push('    String success = errors.isEmpty() ? "true" : "false"');
    }
    lines.push('');
    lines.push(`    message.setProperty("${escapeGroovyString(errorProp)}", error)`);
    lines.push(`    message.setProperty("${escapeGroovyString(errorMsgProp)}", errorMessage)`);
    if (config.successIndicator) {
        lines.push(`    message.setProperty("${escapeGroovyString(config.successIndicator)}", success)`);
        lines.push(`    message.setHeader("${escapeGroovyString(config.successIndicator)}", success)`);
    }

    const assignLines = buildAssignmentsSnippet(extraHeaders, extraProps, '    ');
    if (assignLines.length > 0) {
        lines.push(...assignLines);
    }

    if (logToMpl || combinedMpl.length > 0) {
        lines.push('');
        lines.push('    // Add values to the MPL custom header properties.');
        lines.push('    def messageLog = messageLogFactory.getMessageLog(message)');
        lines.push('    if (messageLog != null) {');
        if (logToMpl) {
            lines.push('        allParams.each { String name ->');
            lines.push('            messageLog.addCustomHeaderProperty(name, params[name] ?: "")');
            lines.push('        }');
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(errorProp)}", error)`);
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(errorMsgProp)}", errorMessage)`);
            if (config.successIndicator) {
                lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(config.successIndicator)}", success)`);
            }
        }
        for (const h of combinedMpl) {
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(h.name)}", ${groovyValueExpression(h)})`);
        }
        lines.push('    }');
    }

    lines.push('');
    lines.push('    return message');
    lines.push('}');
    return lines.join('\n');
}

function buildResponseFieldAccess(rootVar: string, path: string): string {
    const parts = path.split('.').filter(Boolean);
    return parts.reduce((acc, part) => `${acc}?.get("${escapeGroovyString(part)}")`, rootVar);
}

function buildOperandGroovyExpr(op: GroovyOperandRef): string {
    const k = escapeGroovyString(op.key);
    switch (op.source) {
        case 'property':
            return `message.getProperty("${k}")?.toString()?.trim()`;
        case 'header':
            return `message.getHeader("${k}", String)?.toString()?.trim()`;
        case 'responseField':
            return `${buildResponseFieldAccess('apiResponse', op.key)}?.toString()`;
        case 'variable':
            return `${op.key.replace(/[^A-Za-z0-9_]/g, '')}?.toString()`;
        case 'constant':
            return `"${k}"`;
        case 'auto':
            return `(message.getProperty("${k}")?.toString()?.trim() ?: message.getHeader("${k}", String)?.toString()?.trim())`;
    }
}

/**
 * Generates a reusable Groovy script for streaming downstream JSON response parsing,
 * structure/status checks, exchange property validation, BigDecimal calculations,
 * JSON response formatting, success/error tracking, and MPL custom headers
 * (generalized from Russhard_CurrencyConverter/script2.groovy).
 */
function generateResponseProcessingScript(
    rawConfig: GroovyResponseProcessingConfig,
    extraHeaders: NormalizedMplHeader[],
    extraProps: NormalizedMplHeader[],
    extraMplHeaders: NormalizedMplHeader[]
): string {
    const config = normalizeResponseProcessingConfig(rawConfig);
    const parseAsReader = config.parseJsonAsReader !== false;
    const errorProp = config.errorProperty || 'error';
    const errorMsgProp = config.errorMessageProperty || 'errorMessage';
    const successHeader = config.successHeader || 'success';
    const contentType = config.responseContentType || 'application/json';
    const logToMpl = config.logToMpl !== false;
    const requiredProps = (config.requiredProperties || []).map(p => p.trim()).filter(Boolean);
    const mapLookups = config.mapLookups || [];
    const calculations = config.calculations || [];
    const outputFields = config.outputFields;
    const autoLoggedNames = logToMpl
        ? new Set<string>([successHeader, errorProp, errorMsgProp])
        : new Set<string>();
    const seenMplNames = new Set<string>();
    const combinedMpl = [
        ...normalizeMplCustomHeaders(config.mplCustomHeaders),
        ...extraMplHeaders
    ].filter(h => {
        if (h.source === 'auto' && autoLoggedNames.has(h.name)) {
            return false;
        }
        if (seenMplNames.has(h.name)) {
            return false;
        }
        seenMplNames.add(h.name);
        return true;
    });

    const lines: string[] = [
        'import com.sap.gateway.ip.core.customdev.util.Message',
        'import groovy.json.JsonOutput',
        'import groovy.json.JsonSlurper'
    ];
    if (calculations.length > 0 || mapLookups.some(l => l.defaultToOneWhenMatchesBase)) {
        lines.push('import java.math.BigDecimal');
        lines.push('import java.math.MathContext');
    }
    if (mapLookups.some(l => l.caseInsensitive)) {
        lines.push('import java.util.Locale');
    }
    lines.push('');
    lines.push('def Message processData(Message message) {');
    lines.push('    String errorType = null');
    lines.push('    Map apiResponse = [:]');
    lines.push('');
    lines.push('    try {');
    if (parseAsReader) {
        lines.push('        def jsonReader = message.getBody(java.io.Reader)');
        lines.push('        def parsed = new JsonSlurper().parse(jsonReader)');
    } else {
        lines.push('        def bodyText = message.getBody(String.class)');
        lines.push('        def parsed = new JsonSlurper().parseText(bodyText ?: "")');
    }
    lines.push('');
    lines.push('        if (!(parsed instanceof Map)) {');
    lines.push('            errorType = "invalid-response"');
    lines.push('        } else {');
    lines.push('            apiResponse = parsed as Map');
    if (config.statusCheck) {
        const sc = config.statusCheck;
        const fieldExpr = `apiResponse["${escapeGroovyString(sc.field)}"]`;
        if (sc.errorValue !== undefined) {
            lines.push(`            if (${fieldExpr} == "${escapeGroovyString(sc.errorValue)}") {`);
            if (sc.errorDetailField) {
                lines.push(`                errorType = apiResponse["${escapeGroovyString(sc.errorDetailField)}"]?.toString() ?: "unknown-error"`);
            } else {
                lines.push('                errorType = "unknown-error"');
            }
            if (sc.successValue !== undefined) {
                lines.push(`            } else if (${fieldExpr} != "${escapeGroovyString(sc.successValue)}") {`);
                lines.push('                errorType = "invalid-response"');
                lines.push('            }');
            } else {
                lines.push('            }');
            }
        } else if (sc.successValue !== undefined) {
            lines.push(`            if (${fieldExpr} != "${escapeGroovyString(sc.successValue)}") {`);
            if (sc.errorDetailField) {
                lines.push(`                errorType = apiResponse["${escapeGroovyString(sc.errorDetailField)}"]?.toString() ?: "invalid-response"`);
            } else {
                lines.push('                errorType = "invalid-response"');
            }
            lines.push('            }');
        }
    }
    lines.push('        }');
    lines.push('    } catch (Exception e) {');
    lines.push('        errorType = "invalid-response"');
    lines.push('    }');
    lines.push('');

    if (requiredProps.length > 0) {
        lines.push('    if (errorType == null) {');
        lines.push('        List<String> reqProps = [' + requiredProps.map(p => `"${escapeGroovyString(p)}"`).join(', ') + ']');
        lines.push('        for (String propName : reqProps) {');
        lines.push('            def val = message.getProperty(propName)?.toString()?.trim()');
        lines.push('            if (!val) {');
        lines.push('                errorType = "missing-parameter"');
        lines.push('                break');
        lines.push('            }');
        lines.push('        }');
        lines.push('    }');
        lines.push('');
    }

    const declaredLookupVars: string[] = [];
    for (const lookup of mapLookups) {
        const varName = lookup.variableName.replace(/[^A-Za-z0-9_]/g, '');
        declaredLookupVars.push(varName);
        lines.push(`    def ${varName} = null`);
    }

    if (mapLookups.length > 0 || calculations.length > 0 || outputFields) {
        lines.push('    if (errorType == null) {');
        lines.push('        Map<String, Object> computedFields = [:]');

        for (const lookup of mapLookups) {
            const varName = lookup.variableName.replace(/[^A-Za-z0-9_]/g, '');
            const mapExpr = buildResponseFieldAccess('apiResponse', lookup.responseMapField);
            const quotedLookupKey = escapeGroovyString(lookup.keyProperty);
            const rawKeyExpr = lookup.keySource === 'header'
                ? `(message.getHeader("${quotedLookupKey}", String)?.toString()?.trim() ?: message.getProperty("${quotedLookupKey}")?.toString()?.trim())`
                : `(message.getProperty("${quotedLookupKey}")?.toString()?.trim() ?: message.getHeader("${quotedLookupKey}", String)?.toString()?.trim())`;
            const keyExpr = lookup.caseInsensitive ? `${rawKeyExpr}?.toUpperCase(Locale.ROOT)` : rawKeyExpr;
            const notFoundErr = escapeGroovyString(lookup.notFoundErrorType || 'unsupported-code');

            lines.push(`        if (errorType == null) {`);
            lines.push(`            def lookupMap_${varName} = ${mapExpr}`);
            lines.push(`            String lookupKey_${varName} = ${keyExpr}`);
            lines.push(`            if (!(lookupMap_${varName} instanceof Map) || !lookupKey_${varName}) {`);
            lines.push('                errorType = "invalid-response"');
            lines.push('            } else {');
            if (lookup.baseField && lookup.defaultToOneWhenMatchesBase) {
                const baseExpr = `apiResponse["${escapeGroovyString(lookup.baseField)}"]?.toString()?.trim()${lookup.caseInsensitive ? '?.toUpperCase(Locale.ROOT)' : ''}`;
                lines.push(`                String baseKey_${varName} = ${baseExpr}`);
                lines.push(`                ${varName} = (lookupKey_${varName} == baseKey_${varName}) ? BigDecimal.ONE : lookupMap_${varName}[lookupKey_${varName}]`);
            } else {
                lines.push(`                ${varName} = lookupMap_${varName}[lookupKey_${varName}]`);
            }
            lines.push(`                if (${varName} == null) {`);
            lines.push(`                    errorType = "${notFoundErr}"`);
            lines.push('                } else {');
            lines.push(`                    message.setProperty("${escapeGroovyString(varName)}", ${varName}.toString())`);
            lines.push('                }');
            lines.push('            }');
            lines.push('        }');
        }

        for (const calc of calculations) {
            const outKey = escapeGroovyString(calc.outputField);
            const invalidErr = escapeGroovyString(calc.invalidNumberErrorType || 'invalid-amount');
            const leftExpr = buildOperandGroovyExpr(calc.left);
            const rightExpr = buildOperandGroovyExpr(calc.right);
            let mathOp: string;
            switch (calc.operation) {
                case 'multiply':
                    mathOp = 'leftDec.multiply(rightDec, MathContext.DECIMAL128)';
                    break;
                case 'divide':
                    mathOp = 'leftDec.divide(rightDec, MathContext.DECIMAL128)';
                    break;
                case 'add':
                    mathOp = 'leftDec.add(rightDec, MathContext.DECIMAL128)';
                    break;
                case 'subtract':
                    mathOp = 'leftDec.subtract(rightDec, MathContext.DECIMAL128)';
                    break;
            }

            lines.push('        if (errorType == null) {');
            lines.push('            try {');
            lines.push(`                def rawLeft = ${leftExpr}`);
            lines.push(`                def rawRight = ${rightExpr}`);
            lines.push('                if (rawLeft == null || rawRight == null) {');
            lines.push(`                    errorType = "${invalidErr}"`);
            lines.push('                } else {');
            lines.push('                    BigDecimal leftDec = new BigDecimal(rawLeft.toString())');
            lines.push('                    BigDecimal rightDec = new BigDecimal(rawRight.toString())');
            lines.push(`                    computedFields["${outKey}"] = ${mathOp}`);
            lines.push('                }');
            lines.push('            } catch (NumberFormatException e) {');
            lines.push(`                errorType = "${invalidErr}"`);
            lines.push('            } catch (Exception e) {');
            lines.push('                errorType = "invalid-response"');
            lines.push('            }');
            lines.push('        }');
        }

        lines.push('        if (errorType == null) {');
        lines.push('            computedFields.each { k, v -> message.setProperty(k.toString(), v?.toString() ?: "") }');
        if (outputFields && outputFields.length > 0) {
            lines.push('            Map<String, Object> resultPayload = [:]');
            for (const f of outputFields) {
                const outK = escapeGroovyString(f.outputField);
                if (f.source === 'variable') {
                    const cleanVar = f.key.replace(/[^A-Za-z0-9_]/g, '');
                    lines.push(`            resultPayload["${outK}"] = computedFields.containsKey("${escapeGroovyString(f.key)}") ? computedFields["${escapeGroovyString(f.key)}"] : ${declaredLookupVars.includes(cleanVar) ? cleanVar : `message.getProperty("${escapeGroovyString(f.key)}")`}`);
                } else {
                    lines.push(`            resultPayload["${outK}"] = ${buildOperandGroovyExpr(f)}`);
                }
            }
            lines.push('            computedFields.each { k, v -> if (!resultPayload.containsKey(k)) resultPayload[k] = v }');
            lines.push('            message.setBody(JsonOutput.toJson(resultPayload))');
        } else {
            lines.push('            Map<String, Object> resultPayload = new LinkedHashMap<String, Object>(apiResponse)');
            lines.push('            resultPayload.putAll(computedFields)');
            lines.push('            message.setBody(JsonOutput.toJson(resultPayload))');
        }
        lines.push('        }');
        lines.push('    }');
        lines.push('');
    }

    lines.push('    String success = errorType == null ? "true" : "false"');
    lines.push('    String error = errorType == null ? "false" : "true"');
    lines.push('    String errorMessage = errorType ?: ""');
    lines.push('');
    lines.push(`    message.setProperty("${escapeGroovyString(errorProp)}", error)`);
    lines.push(`    message.setProperty("${escapeGroovyString(errorMsgProp)}", errorMessage)`);
    lines.push(`    message.setHeader("${escapeGroovyString(successHeader)}", success)`);
    lines.push(`    message.setHeader("Content-Type", "${escapeGroovyString(contentType)}")`);

    const assignLines = buildAssignmentsSnippet(extraHeaders, extraProps, '    ');
    if (assignLines.length > 0) {
        lines.push(...assignLines);
    }

    lines.push('');
    lines.push('    if (errorType != null) {');
    if (config.errorBodyFormat === 'message') {
        lines.push('        message.setBody(JsonOutput.toJson([success: false, message: errorMessage]))');
    } else {
        lines.push('        message.setBody(JsonOutput.toJson([result: "error", "error-type": errorType]))');
    }
    lines.push('    }');

    if (logToMpl || combinedMpl.length > 0) {
        lines.push('');
        lines.push('    // Add custom header properties visible in the MPL.');
        lines.push('    def messageLog = messageLogFactory.getMessageLog(message)');
        lines.push('    if (messageLog != null) {');
        if (logToMpl) {
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(successHeader)}", success)`);
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(errorProp)}", error)`);
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(errorMsgProp)}", errorMessage)`);
        }
        for (const h of combinedMpl) {
            lines.push(`        messageLog.addCustomHeaderProperty("${escapeGroovyString(h.name)}", ${groovyValueExpression(h)})`);
        }
        lines.push('    }');
    }

    lines.push('');
    lines.push('    return message');
    lines.push('}');
    return lines.join('\n');
}

/**
 * Generates a complete SAP CPI Groovy script from structured options.
 */
export function generateGroovyScript(options: GroovyScriptGenerationOptions): string {
    validateGroovyGenerationOptions(options);

    const extraHeaders = normalizeGroovyAssignments(options.setHeaders, 'setHeaders');
    const extraProps = normalizeGroovyAssignments(options.setProperties, 'setProperties');
    const mplHeaders = normalizeMplCustomHeaders(options.mplCustomHeaders);

    if (options.inputValidation) {
        return generateInputValidationScript(options.inputValidation, extraHeaders, extraProps, mplHeaders);
    }
    if (options.responseProcessing) {
        return generateResponseProcessingScript(options.responseProcessing, extraHeaders, extraProps, mplHeaders);
    }

    const lines: string[] = [
        'import com.sap.gateway.ip.core.customdev.util.Message',
        '',
        'def Message processData(Message message) {'
    ];

    const assignLines = buildAssignmentsSnippet(extraHeaders, extraProps, '    ');
    if (assignLines.length > 0) {
        lines.push(...assignLines);
        lines.push('');
    }

    const mplSnippet = buildMplLoggingSnippet(mplHeaders, '    ');
    if (mplSnippet) {
        lines.push(mplSnippet);
        lines.push('');
    }

    lines.push('    return message');
    lines.push('}');
    return lines.join('\n');
}

/**
 * Augments an existing user-supplied Groovy script with Camel header/property
 * assignments and/or null-safe MPL custom header logging, inserting right before
 * `return message` when present (or appending safely).
 */
export function augmentGroovyScriptWithMpl(
    existingScript: string,
    options: Pick<GroovyScriptGenerationOptions, 'mplCustomHeaders' | 'setHeaders' | 'setProperties'>
): string {
    validateGroovyGenerationOptions(options);

    const extraHeaders = normalizeGroovyAssignments(options.setHeaders, 'setHeaders');
    const extraProps = normalizeGroovyAssignments(options.setProperties, 'setProperties');
    const mplHeaders = normalizeMplCustomHeaders(options.mplCustomHeaders);

    const blocks: string[] = [];
    const assignLines = buildAssignmentsSnippet(extraHeaders, extraProps, '    ');
    if (assignLines.length > 0) {
        blocks.push(assignLines.join('\n'));
    }
    const mplSnippet = buildMplLoggingSnippet(mplHeaders, '    ');
    if (mplSnippet) {
        blocks.push(mplSnippet);
    }

    if (blocks.length === 0) {
        return existingScript;
    }

    const injection = blocks.join('\n\n');
    const returnMatches = [...existingScript.matchAll(/\n[ \t]*return\s+message\b[^\n]*/g)];
    if (returnMatches.length > 0) {
        const lastMatch = returnMatches[returnMatches.length - 1];
        const idx = lastMatch.index!;
        return `${existingScript.slice(0, idx)}\n${injection}${existingScript.slice(idx)}`;
    }

    const trimmed = existingScript.replace(/\s+$/, '');
    if (trimmed.endsWith('}')) {
        const lastBrace = trimmed.lastIndexOf('}');
        return `${trimmed.slice(0, lastBrace)}\n${injection}\n}`;
    }

    return `${trimmed}\n${injection}`;
}
