/**
 * RequiredInputs - environment-specific values the user must supply
 * (security material names, endpoint URLs/hosts) instead of the AI
 * hardcoding them from the prompt.
 *
 * Flow:
 *   1. The AI drafts IFlowJson and leaves these fields empty.
 *   2. getRequiredInputs(json) lists every empty one, with the kind of
 *      value it needs (e.g. a User Credential name, an https URL), so a UI
 *      can render the right control -- a dropdown of the tenant's actual
 *      security material for credentials, a text field for endpoints.
 *   3. applyInputs(json, values) writes the user's answers into the JSON;
 *      fromJson() -> validate() -> compileToZip() then runs unchanged.
 *
 * Works purely on the JSON contract (the same `config` keys
 * ComponentFactory.createAdapter()/createComponent() read), so it never
 * touches adapter internals or the generated XML.
 *
 * Kinds map onto SAP Cloud Integration Security Material types:
 *   UserCredential          -> "User Credentials" (Basic auth, SFTP password, AMQP/Event Mesh OAuth user)
 *   OAuth2ClientCredential  -> "OAuth2 Client Credentials"
 *   KeystoreAlias           -> a Keystore entry alias (client certificate / SFTP public key)
 */

import { IFlowJson } from './ComponentFactory';

export type RequiredInputKind =
    | 'UserCredential'
    | 'OAuth2ClientCredential'
    | 'KeystoreAlias'
    | 'Url'
    | 'Host'
    | 'Text';

export interface RequiredInput {
    /** Stable key the UI sends back, e.g. "receiver.credentialName" or "callCap.url". */
    key: string;
    /** "sender", "receiver", or a component id. */
    target: string;
    /** Config property the value is written to. */
    field: string;
    kind: RequiredInputKind;
    /** Human-readable label, e.g. 'Credential for "CAP" (Request Reply 1)'. */
    label: string;
    /** Value already present in the draft (blank when the AI left it empty). */
    currentValue: string;
}

interface FieldRule {
    field: string;
    kind: RequiredInputKind | ((config: Record<string, any>) => RequiredInputKind | undefined);
    description: string;
}

/** Credential kind for an adapter's `authentication` value, or undefined when none is needed. */
function credentialKindFor(config: Record<string, any>): RequiredInputKind | undefined {
    const auth = String(config.authentication || 'None').toLowerCase().replace(/[\s_-]/g, '');
    if (auth === 'basic') return 'UserCredential';
    if (auth === 'oauth2' || auth === 'oauth2clientcredentials') return 'OAuth2ClientCredential';
    return undefined;
}

/** Client-certificate auth needs a keystore alias instead of a credential name. */
function keystoreKindFor(config: Record<string, any>): RequiredInputKind | undefined {
    const auth = String(config.authentication || '').toLowerCase().replace(/[\s_-]/g, '');
    return auth === 'clientcertificate' ? 'KeystoreAlias' : undefined;
}

/**
 * Per adapter type (outbound/receiver direction, plus mid-flow HttpCall),
 * which config fields are environment-specific. Sender adapters expose a
 * path on this tenant (e.g. "/orders") -- not environment-specific -- so
 * they need no inputs.
 */
const RECEIVER_RULES: Record<string, FieldRule[]> = {
    HTTP: [
        { field: 'url', kind: 'Url', description: 'Endpoint URL' },
        { field: 'credentialName', kind: credentialKindFor, description: 'Credential' },
        { field: 'privateKeyAlias', kind: keystoreKindFor, description: 'Client certificate (keystore alias)' }
    ],
    OData: [
        { field: 'address', kind: 'Url', description: 'Service URL' },
        { field: 'credentialName', kind: credentialKindFor, description: 'Credential' }
    ],
    SOAP: [
        { field: 'url', kind: 'Url', description: 'Endpoint URL' },
        { field: 'credentialName', kind: credentialKindFor, description: 'Credential' },
        { field: 'privateKeyAlias', kind: keystoreKindFor, description: 'Client certificate (keystore alias)' }
    ],
    IDoc: [
        { field: 'address', kind: 'Url', description: 'Endpoint URL' },
        { field: 'credentialName', kind: () => 'UserCredential', description: 'Credential' }
    ],
    SFTP: [
        { field: 'host', kind: 'Host', description: 'SFTP host (host:port)' },
        {
            field: 'credentialName',
            kind: config => String(config.authentication || 'password').toLowerCase().includes('key') ? undefined : 'UserCredential',
            description: 'Credential'
        },
        {
            field: 'privateKeyAlias',
            kind: config => String(config.authentication || '').toLowerCase().includes('key') ? 'KeystoreAlias' : undefined,
            description: 'Private key (keystore alias)'
        }
    ],
    JDBC: [
        { field: 'dataSourceAlias', kind: 'Text', description: 'JDBC data source alias' }
    ]
};

const SENDER_RULES: Record<string, FieldRule[]> = {
    SFTP: RECEIVER_RULES.SFTP,
    AMQP: [
        { field: 'host', kind: 'Host', description: 'Event Mesh host' },
        { field: 'credentialName', kind: () => 'UserCredential', description: 'Credential' }
    ]
};

/** Mid-flow components that carry their own outbound adapter config. */
const COMPONENT_RULES: Record<string, FieldRule[]> = {
    HttpCall: RECEIVER_RULES.HTTP,
    JdbcCall: RECEIVER_RULES.JDBC
};

type ComponentDef = { id?: string; type: string; config: Record<string, any> };

/** Main, Local Integration Process and exception-subprocess component lists. */
function componentLists(json: IFlowJson): ComponentDef[][] {
    return [
        json.components || [],
        ...(json.subProcesses || []).map(s => s.components || []),
        ...((json as any).exceptionSubprocesses || []).map((s: any) => s.components || [])
    ];
}

function isBlank(value: unknown): boolean {
    return value === undefined || value === null || String(value).trim() === '';
}

function collect(
    target: string,
    rules: FieldRule[] | undefined,
    config: Record<string, any>,
    displayName: string,
    onlyMissing: boolean,
    out: RequiredInput[]
): void {
    for (const rule of rules || []) {
        const kind = typeof rule.kind === 'function' ? rule.kind(config) : rule.kind;
        if (!kind) continue;
        const current = config[rule.field];
        if (onlyMissing && !isBlank(current)) continue;
        out.push({
            key: `${target}.${rule.field}`,
            target,
            field: rule.field,
            kind,
            label: `${rule.description} for ${displayName}`,
            currentValue: isBlank(current) ? '' : String(current)
        });
    }
}

/**
 * Lists the environment-specific inputs a draft IFlowJson needs.
 *
 * @param json - the AI's draft IFlowJson
 * @param options.onlyMissing - true (default): only fields that are still
 *        empty. false: every applicable field, including ones the AI did
 *        fill (lets a UI show/override them).
 */
export function getRequiredInputs(json: IFlowJson, options: { onlyMissing?: boolean } = {}): RequiredInput[] {
    const onlyMissing = options.onlyMissing !== false;
    const inputs: RequiredInput[] = [];

    if (json.sender) {
        const cfg = json.sender.config || {};
        collect('sender', SENDER_RULES[json.sender.type], cfg, `"${cfg.system || cfg.name || json.sender.type}" (sender)`, onlyMissing, inputs);
    }
    if (json.receiver) {
        const type = json.receiver.type === 'HTTPS' ? 'HTTP' : json.receiver.type;
        const cfg = json.receiver.config || {};
        collect('receiver', RECEIVER_RULES[type], cfg, `"${cfg.system || cfg.name || type}" (receiver)`, onlyMissing, inputs);
    }

    for (const list of componentLists(json)) {
        for (const comp of list) {
            const rules = COMPONENT_RULES[comp.type];
            if (!rules) continue;
            if (!comp.id) {
                throw new Error(`Component of type ${comp.type} needs an "id" so its required inputs can be addressed.`);
            }
            const cfg = comp.config || {};
            const display = cfg.system ? `"${cfg.system}" (${cfg.name || comp.id})` : `"${cfg.name || comp.id}"`;
            collect(comp.id, rules, cfg, display, onlyMissing, inputs);
        }
    }
    return inputs;
}

/**
 * Returns a copy of `json` with the user's answers written into the
 * matching config fields. Keys are RequiredInput.key values
 * ("receiver.credentialName", "<componentId>.url", ...).
 *
 * @throws if a key does not correspond to an input getRequiredInputs()
 *         reports for this JSON (prevents writing arbitrary properties),
 *         or if a Url value is not an absolute http(s) URL.
 */
export function applyInputs(json: IFlowJson, values: Record<string, string>): IFlowJson {
    const copy: IFlowJson = JSON.parse(JSON.stringify(json));
    const allowed = new Map(getRequiredInputs(copy, { onlyMissing: false }).map(i => [i.key, i]));

    for (const [key, rawValue] of Object.entries(values || {})) {
        const input = allowed.get(key);
        if (!input) {
            throw new Error(`Unknown input "${key}". Expected one of: ${[...allowed.keys()].join(', ') || '(none)'}`);
        }
        const value = String(rawValue ?? '').trim();
        if (input.kind === 'Url' && value && !/^https?:\/\/[^\s/]+/i.test(value)) {
            throw new Error(`${input.label}: "${value}" is not an absolute http(s) URL`);
        }

        const config = configFor(copy, input.target);
        if (config) config[input.field] = value;
    }
    return copy;
}

function configFor(json: IFlowJson, target: string): Record<string, any> | undefined {
    if (target === 'sender') return json.sender && (json.sender.config = json.sender.config || {});
    if (target === 'receiver') return json.receiver && (json.receiver.config = json.receiver.config || {});
    for (const list of componentLists(json)) {
        const comp = list.find(c => c.id === target);
        if (comp) return (comp.config = comp.config || {});
    }
    return undefined;
}

/** Well-formed stand-in per kind, used only by withDraftPlaceholders(). */
const DRAFT_PLACEHOLDERS: Record<RequiredInputKind, string> = {
    UserCredential: 'DRAFT_USER_CREDENTIAL',
    OAuth2ClientCredential: 'DRAFT_OAUTH2_CREDENTIAL',
    KeystoreAlias: 'draft_keystore_alias',
    Url: 'https://draft.invalid/endpoint',
    Host: 'draft.invalid:22',
    Text: 'DRAFT_VALUE'
};

/**
 * Returns a copy of a draft with every missing required input filled by a
 * well-formed stand-in, so the draft can be checked with the normal
 * fromJson() -> validate() pipeline before the user has supplied the real
 * values. Never compile the result into a ZIP -- use applyInputs() with
 * the user's actual answers for that.
 */
export function withDraftPlaceholders(json: IFlowJson): IFlowJson {
    const values: Record<string, string> = {};
    for (const input of getRequiredInputs(json)) {
        values[input.key] = DRAFT_PLACEHOLDERS[input.kind];
    }
    return applyInputs(json, values);
}
