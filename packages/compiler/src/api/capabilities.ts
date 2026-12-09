/**
 * Capabilities API - Expose compiler metadata for AI/CAP consumption
 *
 * This module provides a read-only view of the compiler's canonical metadata,
 * allowing AI/CAP layers to discover supported components, adapters, and their
 * configuration requirements without duplicating the registry.
 *
 * SINGLE SOURCE OF TRUTH: All data comes from existing ComponentRegistry,
 * ComponentFactory, and component class constructors.
 */

import { ComponentRegistry, ComponentDefinition } from '../registry/ComponentRegistry';
import { ComponentType, AdapterType, AdapterDirection } from '../factory/ComponentFactory';

/**
 * Component capability metadata
 */
export interface ComponentCapability {
    /** Component type name (e.g., "ContentModifier", "GroovyScript") */
    type: ComponentType;

    /** Human-readable display name */
    displayName: string;

    /** Required configuration properties */
    requiredProperties: string[];

    /** Optional configuration properties with descriptions */
    optionalProperties: Record<string, string>;

    /** Example configuration */
    example?: Record<string, any>;

    /** Special requirements and validation rules */
    notes?: string;
}

/**
 * Adapter capability metadata
 */
export interface AdapterCapability {
    /** Adapter type (e.g., "HTTP", "HTTPS", "OData") */
    type: AdapterType;

    /** Direction: Sender or Receiver */
    direction: AdapterDirection;

    /** Human-readable display name */
    displayName: string;

    /** Required configuration properties */
    requiredProperties: string[];

    /** Optional configuration properties with descriptions */
    optionalProperties: Record<string, string>;

    /** Example configuration */
    example?: Record<string, any>;

    /** Special requirements and validation rules */
    notes?: string;
}

/**
 * Complete capabilities response
 */
export interface Capabilities {
    /** Supported component types with metadata */
    components: ComponentCapability[];

    /** Supported adapter types with metadata */
    adapters: AdapterCapability[];

    /** Supported resource types */
    resources: string[];

    /** Rule for environment-specific values (endpoints, credentials) the user supplies after generation */
    environmentInputs: string;

    /** Optional top-level IFlowJson fields besides name/sender/receiver/components/connections/resources */
    flowProperties: Record<string, string>;
}

/**
 * Component-specific configuration requirements
 * Derived from ComponentFactory validation logic
 */
const COMPONENT_REQUIREMENTS: Record<ComponentType, { required: string[]; optional: Record<string, string>; example?: Record<string, any>; notes?: string }> = {
    'ContentModifier': {
        required: [],
        optional: {
            'name': 'Display name for the component',
            'bodyType': 'Body modification type -- "constant" or "expression" (case-insensitive, normalized to lowercase). Omit if this Content Modifier only sets headers/properties and should leave the body untouched.',
            'propertyTable': 'SAP\'s "<row>...</row>"-encoded exchange-property assignment table (string). Leave unset if not setting properties.',
            'headers': 'Headers to set, as an array of { name, value, type? } (type: "constant" (default), "expression", "header", "property", "xpath"), e.g. [{ "name": "Content-Type", "value": "application/json" }]. Preferred over headerTable -- the compiler encodes it exactly as SAP\'s editor does.',
            'properties': 'Exchange properties to set, same shape as headers.',
            'headerTable': 'SAP\'s "<row>...</row>"-encoded header assignment table (string). Leave unset if not setting headers.',
            'wrapContent': 'The NEW message body (string) -- it REPLACES the incoming payload entirely. Only set it when the user explicitly asks to set/replace the message body. NEVER put a header or property value here (e.g. a Content-Type of "application/json" belongs in headers, not wrapContent). Leave unset to pass the incoming body through unchanged. NOT a boolean flag.'
        },
        example: {
            name: 'Set Content Type',
            headers: [{ name: 'Content-Type', value: 'application/json' }]
        },
        notes: 'bodyType must be "constant" (wrapContent is a literal string) or "expression" (wrapContent is a SAP simple-expression string, e.g. "${header.orderId}") -- any other value, or a non-string wrapContent/propertyTable/headerTable, is rejected rather than silently accepted, since that previously produced a Content Modifier step SAP shows as unconfigured ("Modifies incoming message with additional information") instead of actually running.'
    },
    'Router': {
        required: [],
        optional: {
            'name': 'Display name for the component',
            'routes': 'Array of routing conditions and targets - each route must have {condition, target, name?}. Use SAP single "=" syntax (e.g. "${property.error} = \'true\'", NEVER "=="). `target` may be a component id, "EndEvent", or "receiver".',
            'defaultRoute': 'Default route when no condition matches - must have {target, name?}'
        },
        example: {
            name: 'Route Order',
            routes: [
                { name: 'success', condition: "${property.error} = 'false'", target: 'callApi' },
                { name: 'express', condition: "${header.orderType} = 'express'", target: 'expressHandler' }
            ],
            defaultRoute: { name: 'error', target: 'inputErrorResponse' }
        },
        notes: 'CRITICAL: Router requires BOTH routes configuration AND corresponding connections. For each route targeting a component (including defaultRoute), you MUST add a connection from the router ID to the route target. Use SAP Simple Expression "=" (or !=, >, >=, <, <=, contains, not, in, regex), never "==". Routes targeting "EndEvent" or "receiver" do not require a component target (and explicit connections to "EndEvent"/"receiver" are also supported for multi-branch error/success endings). Validation error RT-003 occurs when a component target is missing a connection. Minimum 2 routes required (at least 1 conditional route + 1 default route).'
    },
    'GroovyScript': {
        required: ['scriptName'],
        optional: {
            'name': 'Display name for the component',
            'scriptContent': 'Optional inline Groovy source (auto-registered as a GroovyResource if not already declared in resources[])',
            'mplCustomHeaders': 'SAP CPI Message Processing Log custom headers (written via messageLogFactory.getMessageLog(message) -> messageLog.addCustomHeaderProperty(name, value), null-safe). Accepts array of header names or { name, source?: "property"|"header"|"constant"|"body"|"expression", key?, value?, defaultValue? }, or { name: value } map (supports "${header.X}"/"${property.X}"). NOT Camel headers or exchange properties -- independent MPL monitoring headers.',
            'setHeaders': 'Camel message headers to set via message.setHeader() (array or { name: value } map, independent of MPL custom headers).',
            'setProperties': 'Exchange properties to set via message.setProperty() (array or { name: value } map, independent of MPL custom headers).',
            'inputValidation': 'Reusable query-parameter validation generator: { sourceHeader?: "CamelHttpQuery", requiredParams: string[], optionalParams?: string[], urlDecode?: boolean, rejectEmpty?: boolean, setHeaders?: boolean, setProperties?: boolean, errorProperty?: "error", errorMessageProperty?: "errorMessage", successIndicator?: string, logToMpl?: boolean, mplCustomHeaders?: ... }. Reads CamelHttpQuery, URL-decodes, validates required/non-empty params, writes them to headers+properties, sets error="true"/"false" and errorMessage, and logs to MPL.',
            'responseProcessing': 'Reusable downstream JSON response processor: { parseJsonAsReader?: boolean, statusCheck?: { field: string, successValue?: string, errorValue?: string, errorDetailField?: string }, requiredProperties?: string[] (EXCHANGE PROPERTY names from earlier steps e.g. ["amount","currencyTarget"], NOT JSON response field names!), mapLookups?: [{ variableName: string, responseMapField: string, keyProperty: string, caseInsensitive?: boolean, baseField?: string, defaultToOneWhenMatchesBase?: boolean, notFoundErrorType?: string }], calculations?: [{ outputField: string, operation: "multiply"|"divide"|"add"|"subtract", left: { source: "property"|"header"|"responseField"|"variable"|"constant", key: string }, right: { source: ..., key: string }, invalidNumberErrorType?: string }], outputFields?: [{ outputField: string, source: "property"|"header"|"responseField"|"variable"|"constant", key: string }], errorProperty?: "error", errorMessageProperty?: "errorMessage", successHeader?: "success", responseContentType?: "application/json", errorBodyFormat?: "errorType"|"message", logToMpl?: boolean, mplCustomHeaders?: ... }.'
        },
        example: {
            name: 'Validate Input and Log MPL',
            scriptName: 'validateInput.groovy',
            inputValidation: {
                requiredParams: ['orderId', 'customerId'],
                successIndicator: 'success',
                logToMpl: true
            }
        },
        notes: 'Multiple GroovyScript steps are supported in one flow (give each a distinct scriptName and id). When mplCustomHeaders, setHeaders, setProperties, inputValidation, responseProcessing, or scriptContent are supplied, the compiler automatically generates/instruments and packages the .groovy resource; if resources[] also declares a matching scriptName, mplCustomHeaders/setHeaders/setProperties augment it safely.'
    },
    'DataStore': {
        required: ['storageName'],
        optional: {
            'name': 'Display name for the component',
            'operation': 'Operation type: put, get, or delete',
            'entryId': 'Unique identifier for the entry',
            'visibility': 'local or global',
            'encrypt': 'Whether to encrypt the data',
            'expire': 'TTL in days'
        },
        example: {
            name: 'Store Order',
            operation: 'put',
            storageName: 'OrderStore',
            entryId: '${header.orderId}'
        }
    },
    'Multicast': {
        required: [],
        optional: {
            'name': 'Display name for the component'
        },
        example: {
            name: 'Send to Multiple Systems'
        }
    },
    'Splitter': {
        required: ['expression'],
        optional: {
            'name': 'Display name for the component',
            'expressionType': 'XPath or Token',
            'streaming': 'Enable streaming for large messages',
            'parallelProcessing': 'Enable parallel processing',
            'stopOnException': 'Stop on first exception'
        },
        example: {
            name: 'Split Orders',
            expression: '/Orders/Order',
            expressionType: 'XPath'
        }
    },
    'Gather': {
        required: [],
        optional: {
            'name': 'Display name for the component',
            'aggregationAlgorithm': 'Algorithm for aggregating messages',
            'messageType': 'Message type format',
            'targetXPath': 'Target XPath for aggregation',
            'sourceXPath': 'Source XPath for aggregation'
        },
        example: {
            name: 'Aggregate Results',
            aggregationAlgorithm: 'sap-identical-multi-mapping'
        }
    },
    'MessageMapping': {
        required: ['mappingName'],
        optional: {
            'name': 'Display name for the component'
        },
        example: {
            name: 'Transform to Invoice',
            mappingName: 'Order_to_Invoice.mmap'
        },
        notes: 'The actual .mmap file content is a SEPARATE resources[] entry (type: "mapping", name matching mappingName), not part of this component\'s own config. If you don\'t have real .mmap content exported from SAP\'s graphical mapping editor, supply minimal placeholder content (e.g. "<mapping></mapping>") -- the compiler auto-generates a valid SAP XI Transformation structure. To make that generated mapping link real schemas instead of shipping unlinked (which the user would otherwise configure graphically after import), also set sourceXsd/sourceRootElement and/or targetXsd/targetRootElement on that SAME resources[] mapping entry, e.g. { "type": "mapping", "name": "Order_to_Invoice.mmap", "content": "<mapping></mapping>", "sourceXsd": "Order.xsd", "sourceRootElement": "Order", "targetXsd": "Invoice.xsd", "targetRootElement": "Invoice" }. Both xsd+rootElement must be given together, and the named xsd MUST also be declared as its own { "type": "xsd", ... } resources[] entry -- referencing a schema that isn\'t packaged is rejected, not silently accepted (this was a real reported bug: the mapping ended up linking schema filenames that were never packaged, so SAP opened it with empty structures and validation errors). Linking schemas alone still maps ZERO fields -- SAP shows every target field unmapped (red) unless you ALSO set fieldMappings on that same mapping entry: an explicit list of { "sourcePath": "...", "targetPath": "..." } pairs relative to the source/target root element (e.g. { "sourcePath": "Name", "targetPath": "Name" }, or for a nested field { "sourcePath": "Address/City", "targetPath": "Address/City" }). Each path segment must be a real element name declared in the corresponding xsd -- a field that doesn\'t exist there is rejected (this was also a real reported bug: the mapping opened with correct structures but no actual mapping expressions, so every target field showed unmapped/red). fieldMappings is never inferred automatically by matching source/target field names -- you must state each mapping explicitly.'
    },
    'XmlValidator': {
        required: ['xsd'],
        optional: {
            'name': 'Display name for the component',
            'preventException': 'Continue with errors in headers instead of throwing'
        },
        example: {
            name: 'Validate Order',
            xsd: '/xsd/OrderSchema.xsd'
        }
    },
    'XsltMapping': {
        required: ['mappingName'],
        optional: {
            'name': 'Display name for the component',
            'outputFormat': 'Bytes or String'
        },
        example: {
            name: 'Transform to Invoice',
            mappingName: 'OrderToInvoice.xsl'
        }
    },
    'ProcessCall': {
        required: ['processId'],
        optional: {
            'name': 'Display name for the component',
            'looping': 'Whether to loop over message splits'
        },
        example: {
            name: 'Call Data Lookup',
            processId: 'dataLookupProcess'
        },
        notes: 'Invokes a Local Integration Process declared in the SAME iFlow -- NOT another integration flow (use ProcessDirectCall for that). `processId` must match the `id` of an entry in the top-level "subProcesses" array (falls back to that entry\'s "name" if no "id" was given); fromJson() resolves this reference automatically to the real generated process id. A `processId` that does not match any declared subProcess fails validate() with PC-001 ("Local Integration Process does not exist") rather than silently producing a ZIP SAP will reject on import. Example: { "subProcesses": [{ "id": "dataLookupProcess", "name": "Data Lookup", "components": [...], "connections": [...] }] } alongside a ProcessCall component with processId: "dataLookupProcess".'
    },
    'JdbcCall': {
        required: ['dataSourceAlias'],
        optional: {
            'name': 'Display name for the component',
            'system': 'Name of the receiver system shown in the collaboration diagram (defaults to name)',
            'connectionTimeout': 'Connection Timeout, in seconds (default: 60)',
            'queryTimeout': 'Query/Response Timeout, in seconds (default: 60)',
            'maxRecords': 'Maximum Records to return (default: 100)',
            'batchMode': 'Whether statements are executed as a batch (default: false)',
            'batchOperation': '"atomic" or "notAtomic" (default: "atomic")'
        },
        example: {
            name: 'Query Orders DB',
            dataSourceAlias: 'ORDERS_DB'
        },
        notes: 'Mid-flow request-reply call to a database via JDBC (SAP CPI has no JDBC sender -- it is always called mid-flow, never used as the flow\'s sender). The SQL statement is NOT a property of this component: it is the message body at the time of the call. Always connect a preceding ContentModifier (with wrapContent set to the SQL) into this component. Multiple JdbcCall instances are supported in the same flow -- give each an explicit, unique "id" in the components array so results/errors can be traced back to a specific call. Unsupported properties are rejected, not silently ignored.'
    },
    'ProcessDirectCall': {
        required: ['address'],
        optional: {
            'name': 'Display name for the component',
            'system': 'Name of the connected system shown in the collaboration diagram (defaults to name)'
        },
        example: {
            name: 'Call Domestic Order Flow',
            address: '/process/domestic-orders'
        },
        notes: 'Mid-flow request-reply call to ANOTHER integration flow via the Process Direct adapter (in-memory, same tenant, no network hop) -- the target flow must expose a matching Process Direct Sender at the same "address". Unlike JdbcCall, this has no query/body requirement: the current message is simply passed to the target flow, and processing continues with whatever it returns. `address` must be a relative path beginning with "/" (e.g. "/process/domestic-orders") and must match the target flow\'s Process Direct Sender address exactly. Multiple ProcessDirectCall instances are supported in the same flow -- give each an explicit, unique "id". Unsupported properties are rejected, not silently ignored.'
    },
    'HttpCall': {
        required: ['url'],
        optional: {
            'name': 'Display name for the step (e.g. "Request Reply 1")',
            'system': 'Name of the called system, shown as the receiver participant in the diagram (e.g. "CAP", "S4HANA"). Defaults to "Receiver".',
            'method': 'HTTP method: GET, POST, PUT, DELETE or PATCH (default: POST)',
            'authentication': '"None", "Basic", "OAuth2" or "ClientCertificate" (default: None)',
            'credentialName': 'Name of the deployed User Credentials / OAuth2 artifact. Leave "" unless the user gives the exact name -- it is selected from the tenant after generation.',
            'timeout': 'Request timeout in milliseconds (default: 60000)',
            'allowedRequestHeaders': 'Request headers forwarded to the endpoint (default: "*")',
            'allowedResponseHeaders': 'Response headers kept on the message (default: "*")',
            'throwExceptionOnFailure': 'Whether HTTP 4xx/5xx responses throw an exception (default: true). Set false when a downstream GroovyScript inspects error JSON bodies.',
            'channelName': 'Name of the HTTP channel itself (default: "HTTP")'
        },
        example: {
            name: 'Request Reply 1',
            system: 'CAP',
            url: '',
            method: 'POST',
            authentication: 'Basic',
            credentialName: ''
        },
        notes: '`url` must be present in config but may be "" when the user did not state the exact endpoint (see environmentInputs) -- it is filled in after generation. SAP "Request Reply" step calling an external HTTP/REST/OData endpoint mid-flow via an HTTP Receiver adapter, then continuing with the response. USE THIS (not a flow-level "receiver") whenever the user says "Request Reply", "call ... and get the response", or the flow continues/ends after calling the system -- and in that case OMIT the top-level "receiver" entirely: the flow then ends in a plain End event with no receiver channel, exactly as SAP models it. Multiple HttpCall instances are supported -- give each a unique "id". Unsupported properties are rejected, not silently ignored.'
    },
    'RFC': {
        // RFC is NOT a real component type -- it has no mid-flow BPMN
        // representation in SAP Cloud Integration (evidence:
        // rfc_reference.zip shows it is always the flow's own receiver
        // adapter, never a serviceTask/callActivity). This entry exists
        // only so `ComponentType` (which includes 'RFC' purely so
        // fromJson() can recognize and correct the common mistake of
        // declaring it as a components[] entry -- see
        // ComponentFactory.normalizeRfcComponents()) type-checks. It is
        // NEVER present in getCapabilities().components, because that list
        // is built from ComponentRegistry entries and RFC intentionally has
        // none. Use the 'RFC' entry under capabilities.adapters (Receiver
        // direction) instead -- declare it as
        // `receiver: { type: "RFC", config: {...} }`, not as a component.
        required: [],
        optional: {},
        notes: 'Not a real component -- see capabilities.adapters for "RFC" (Receiver only). If an RFC entry appears in "components", fromJson() automatically treats it as the flow\'s receiver instead.'
    },
    'JMS': {
        // JMS is NOT a real component type -- it has no mid-flow BPMN
        // representation in SAP Cloud Integration either (evidence:
        // jms_reference.zip shows both its Sender and Receiver as
        // flow-level messageFlows, never a serviceTask/callActivity). This
        // entry exists only so `ComponentType` type-checks; it is NEVER
        // present in getCapabilities().components (that list is built from
        // ComponentRegistry entries, and JMS intentionally has none). Use
        // the 'JMS' entries under capabilities.adapters (Sender AND
        // Receiver) instead -- declare it as `sender`/`receiver: { type:
        // "JMS", config: {...} }`, not as a component.
        required: [],
        optional: {},
        notes: 'Not a real component -- see capabilities.adapters for "JMS" (Sender and Receiver). Calling createComponent(\'JMS\', ...) directly throws a clear error explaining this.'
    },
    'AMQP': {
        // AMQP is NOT a real component type -- it has no mid-flow BPMN
        // representation in SAP Cloud Integration either (evidence:
        // amqp_reference.zip shows only a Sender flow-level messageFlow,
        // never a serviceTask/callActivity). This entry exists only so
        // `ComponentType` type-checks; it is NEVER present in
        // getCapabilities().components. Use the 'AMQP' entry under
        // capabilities.adapters (Sender only) instead -- declare it as
        // `sender: { type: "AMQP", config: {...} }`, not as a component.
        required: [],
        optional: {},
        notes: 'Not a real component -- see capabilities.adapters for "AMQP" (Sender only). Calling createComponent(\'AMQP\', ...) directly throws a clear error explaining this.'
    }
};

/**
 * Adapter-specific configuration requirements
 */
const ADAPTER_REQUIREMENTS: Record<AdapterType, Record<AdapterDirection, { required: string[]; optional: Record<string, string>; example?: Record<string, any>; notes?: string }>> = {
    'HTTP': {
        'Sender': {
            required: ['address'],
            optional: {
                'name': 'Display name',
                'allowedMethods': 'Allowed HTTP methods (omit to allow all, which is SAP\'s default)',
                'authentication': 'Authentication type',
                'userRole': 'User role for authorization',
                'system': 'Name of the sending system, shown as the sender participant in the diagram (e.g. "Postman"). Defaults to "Sender".'
            },
            example: {
                address: '/api/orders'
            }
        },
        'Receiver': {
            required: [],
            optional: {
                'name': 'Display name',
                'url': 'Target URL ("" unless the user states it -- see environmentInputs)',
                'method': 'HTTP method',
                'authentication': 'Authentication type',
                'credentialName': 'Credential name',
                'timeout': 'Request timeout in milliseconds (default: 60000)',
                'system': 'Name of the receiving system, shown as the receiver participant in the diagram. Defaults to "Receiver".'
            },
            example: {
                url: 'https://api.example.com/orders',
                method: 'POST'
            }
        }
    },
    'HTTPS': {
        'Sender': {
            required: ['address'],
            optional: {
                'name': 'Display name',
                'allowedMethods': 'Allowed HTTP methods (omit to allow all, which is SAP\'s default)',
                'authentication': 'Authentication type',
                'userRole': 'User role for authorization',
                'system': 'Name of the sending system, shown as the sender participant in the diagram (e.g. "Postman"). Defaults to "Sender".'
            },
            example: {
                address: '/api/orders'
            }
        },
        'Receiver': {
            required: [],
            optional: {
                'name': 'Display name',
                'url': 'Target URL ("" unless the user states it -- see environmentInputs)',
                'method': 'HTTP method',
                'authentication': 'Authentication type',
                'credentialName': 'Credential name',
                'timeout': 'Request timeout in milliseconds (default: 60000)',
                'system': 'Name of the receiving system, shown as the receiver participant in the diagram. Defaults to "Receiver".'
            },
            example: {
                url: 'https://api.example.com/orders',
                method: 'POST'
            }
        }
    },
    'OData': {
        'Sender': {
            required: ['resourcePath'],
            optional: {
                'name': 'Display name',
                'version': 'OData version (V2 or V4)',
                'pollingInterval': 'Polling interval in ms',
                'filter': 'OData filter expression'
            },
            example: {
                resourcePath: 'Orders'
            }
        },
        'Receiver': {
            required: ['resourcePath', 'operation'],
            optional: {
                'name': 'Display name',
                'version': 'OData version (V2 or V4)',
                'filter': 'OData filter expression',
                'address': 'Service address'
            },
            example: {
                resourcePath: 'Orders',
                operation: 'Query'
            }
        }
    },
    'SFTP': {
        'Sender': {
            required: ['host', 'directory', 'credentialName'],
            optional: {
                'name': 'Display name',
                'filePattern': 'File pattern to match',
                'port': 'SFTP port'
            },
            example: {
                host: 'sftp.example.com',
                directory: '/incoming',
                credentialName: 'SFTP_Creds'
            }
        },
        'Receiver': {
            required: ['host', 'directory', 'fileName', 'credentialName'],
            optional: {
                'name': 'Display name',
                'port': 'SFTP port',
                'fileExists': 'Action when file exists'
            },
            example: {
                host: 'sftp.example.com',
                directory: '/outgoing',
                fileName: 'order.xml',
                credentialName: 'SFTP_Creds'
            }
        }
    },
    'SOAP': {
        'Sender': {
            required: [],
            optional: {
                'name': 'Display name',
                'address': 'SOAP endpoint address'
            },
            example: {
                address: '/soap/service'
            }
        },
        'Receiver': {
            required: [],
            optional: {
                'name': 'Display name',
                'url': 'SOAP service URL',
                'soapAction': 'SOAP action',
                'soapVersion': 'SOAP version (SOAP 1.1 or SOAP 1.2)'
            },
            example: {
                url: 'https://soap.example.com/service'
            }
        }
    },
    'IDoc': {
        'Sender': {
            required: ['address', 'credentialName'],
            optional: {
                'name': 'Display name'
            },
            example: {
                address: 'http://s4hana:44300/sap/bc/srt/idoc',
                credentialName: 'S4_Creds'
            }
        },
        'Receiver': {
            required: ['address', 'credentialName'],
            optional: {
                'name': 'Display name',
                'locationId': 'SAP Cloud Connector location ID',
                'sapMessageIdDetermination': 'Message ID determination strategy'
            },
            example: {
                address: 'http://s4hana:44300/sap/bc/srt/idoc?sap-client=100',
                credentialName: 'S4_Creds'
            }
        }
    },
    'JDBC': {
        // No 'Sender' entry: SAP CPI has no JDBC sender direction. Prefer
        // the 'JdbcCall' component (mid-flow, supports multiple instances)
        // over this flow-level receiver, which only covers a single JDBC
        // call at the very end of the flow.
        'Receiver': {
            required: ['dataSourceAlias'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the receiver system shown in the collaboration diagram',
                'connectionTimeout': 'Connection Timeout, in seconds (default: 60)',
                'queryTimeout': 'Query/Response Timeout, in seconds (default: 60)',
                'maxRecords': 'Maximum Records to return (default: 100)',
                'batchMode': 'Whether statements are executed as a batch (default: false)',
                'batchOperation': '"atomic" or "notAtomic" (default: "atomic")'
            },
            example: {
                dataSourceAlias: 'ORDERS_DB'
            }
        }
    } as any,
    'ProcessDirect': {
        // Unlike JDBC, Process Direct genuinely has both directions in real
        // SAP exports: Sender exposes this flow to be called by another
        // flow; Receiver calls out to another flow. Prefer the
        // 'ProcessDirectCall' component for the mid-flow, multi-instance
        // Receiver case -- this flow-level entry only covers a single call.
        'Sender': {
            required: ['address'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the connected system shown in the collaboration diagram'
            },
            example: {
                address: '/process/orders'
            }
        },
        'Receiver': {
            required: ['address'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the connected system shown in the collaboration diagram'
            },
            example: {
                address: '/process/orders'
            }
        }
    },
    'RFC': {
        // No 'Sender' entry: SAP CPI has no RFC sender direction -- RFC is
        // always a synchronous, outbound-only call from Cloud Integration
        // into an SAP system's remote-enabled function module.
        'Receiver': {
            required: ['destination'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the receiver system shown in the collaboration diagram (defaults to name)',
                'transactioncommit': 'Whether to send a confirm transaction (SAP UI label: "Send Confirm Transaction", default: false)',
                'newConnection': 'Whether to always create a new RFC connection (SAP UI label: "Create New Connection", default: false)'
            },
            example: {
                destination: 'S4_RFC_DEST'
            }
        }
    } as any,
    'JMS': {
        // Unlike RFC/JDBC, JMS genuinely has both directions in the real
        // SAP export (jms_reference.zip): Sender consumes from a queue to
        // trigger the flow; Receiver sends the current message to a queue.
        'Sender': {
            required: ['queueName'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the sender system shown in the collaboration diagram (defaults to name)',
                'numberConcurrentProcesses': 'Number of concurrent processes consuming the queue (default: 1)',
                'maxRetryInterval': 'Maximum retry interval in seconds (default: 60)',
                'useDeadLetterQueue': 'Whether to use a dead letter queue on failure (default: true)',
                'exponentialBackoff': 'Whether to use exponential backoff between retries (default: true)',
                'retryInterval': 'Retry interval in seconds (default: 1)'
            },
            example: {
                queueName: 'IDocProcessing'
            }
        },
        'Receiver': {
            required: ['queueName'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the receiver system shown in the collaboration diagram (defaults to name)',
                'useMessageCompression': 'Whether to compress the message before sending (default: true)',
                'encryptMessage': 'Whether to encrypt the message before sending (default: true)',
                'retentionThresholdAlerting': 'Retention threshold alerting, in days (default: 2)',
                'expirationPeriod': 'Message expiration period, in days (default: 30)',
                'transferExchangeProperties': 'Whether to transfer exchange properties onto the JMS message (default: true)'
            },
            example: {
                queueName: 'IDocProcessing'
            }
        }
    },
    'AMQP': {
        // No 'Receiver' entry: no AMQP receiver is evidenced in the
        // reference export (amqp_reference.zip) -- AMQP here is SAP Event
        // Mesh's AMQP 1.0 adapter, always a Sender consuming from a
        // queue/topic to trigger the flow. Not RabbitMQ-style AMQP 0.9.1 --
        // no exchange/routingKey/virtualHost concept exists.
        'Sender': {
            // host/port/credentialName are REQUIRED: SAP's own AMQP adapter
            // schema rejects a flow missing any of them ("Attribute 'Host'
            // is mandatory", "Attribute 'Credential Name' is mandatory",
            // "Enter a value between 1 and 65535" for port) -- confirmed by
            // live SAP Integration Suite validation, not merely assumed.
            required: ['destinationName', 'host', 'port', 'credentialName'],
            optional: {
                'name': 'Display name',
                'system': 'Name of the sender system shown in the collaboration diagram (defaults to name)',
                'path': 'WebSocket path, e.g. "/protocols/amqp10ws" (no generic default -- tenant-specific)',
                'authentication': 'Authentication method name (no generic default -- tenant-specific)',
                'connectWithTLS': 'Whether to connect using TLS (default: true)',
                'disableReplyTo': 'Whether to disable the reply-to header (default: false)',
                'numberConcurrentProcesses': 'Number of concurrent processes consuming the destination (default: 1)',
                'maxRetries': 'Maximum number of retries (default: 1)',
                'queuePrefetch': 'Number of messages to prefetch (default: 5)',
                'consumeExpiredMessages': 'Whether to consume expired messages (default: false)',
                'deliveryState': 'Delivery state on failure, e.g. "REJECTED" (no generic default -- tenant-specific)'
            },
            example: {
                destinationName: 'queue:sap/s4/EMD/Batch_D3_InitialLoad_Queue',
                host: '{{EMHOST}}',
                port: '{{EMPORT}}',
                credentialName: '{{EMUser}}'
            },
            notes: 'host, port, and credentialName are REQUIRED and must never be empty -- SAP rejects a missing/blank value for any of them on import ("Attribute \'Host\' is mandatory", "Attribute \'Credential Name\' is mandatory", "Enter a value between 1 and 65535" for port). port must be an integer between 1 and 65535. Use the EXACT property names host/port/credentialName -- do NOT invent alternatives such as hostname, server, credential, credentialId, or credentialAlias. If the real Event Mesh host/port/credential is not known at generation time (the common case -- this is tenant-specific infrastructure data, never invent a real-looking value), supply a SAP-style externalized-parameter placeholder string instead of a literal value, e.g. host: "{{EMHOST}}", port: "{{EMPORT}}", credentialName: "{{EMUser}}" -- this is the exact convention the reference SAP export itself uses. The compiler automatically registers each "{{...}}" placeholder as a real SAP externalized parameter (parameters.prop/parameters.propdef entries matching the reference\'s own structure) AND fills in a non-empty, clearly-fake default value for it (e.g. "your-event-mesh-host.example.com" for host, 443 for port, "REPLACE_WITH_CREDENTIAL_NAME" for credentialName) -- confirmed by live SAP import that externalizing a field does NOT exempt it from needing a real (even if placeholder) value; SAP resolves and validates the placeholder\'s underlying value, it does not skip validation just because a <reference> exists. The user replaces this default with the real value after import via Configure > Externalized Parameters. A literal, valid port number (1-65535) is also accepted directly when known.'
        }
    } as any
};

/**
 * Map ComponentRegistry keys to ComponentType
 */
const REGISTRY_TO_TYPE: Record<string, ComponentType> = {
    'Enricher': 'ContentModifier',
    'Router': 'Router',
    'ScriptCollection': 'GroovyScript',
    'DBStorage': 'DataStore',
    'Multicast': 'Multicast',
    'GeneralSplitter': 'Splitter',
    'Gather': 'Gather',
    'MessageMapping': 'MessageMapping',
    'XmlValidator': 'XmlValidator',
    'XSLTMapping': 'XsltMapping',
    'ProcessCall': 'ProcessCall',
    'JdbcCall': 'JdbcCall',
    'ProcessDirectCall': 'ProcessDirectCall',
    'HttpCall': 'HttpCall'
};

/**
 * Get capabilities information
 *
 * Returns metadata about all supported components, adapters, and their
 * configuration requirements. This data comes from the existing ComponentRegistry
 * and factory validation logic.
 *
 * @returns Capabilities object with components, adapters, and resources
 */
export function getCapabilities(): Capabilities {
    // Build component capabilities from registry
    const components: ComponentCapability[] = [];

    for (const [registryKey, definition] of Object.entries(ComponentRegistry)) {
        const componentType = REGISTRY_TO_TYPE[registryKey];
        if (!componentType) {
            continue; // Skip adapters like HTTPS
        }

        const requirements = COMPONENT_REQUIREMENTS[componentType];
        if (!requirements) {
            continue;
        }

        components.push({
            type: componentType,
            displayName: definition.displayName,
            requiredProperties: requirements.required,
            optionalProperties: requirements.optional,
            example: requirements.example,
            notes: requirements.notes
        });
    }

    // Build adapter capabilities
    const adapters: AdapterCapability[] = [];

    for (const adapterType of ['HTTP', 'HTTPS', 'OData', 'SFTP', 'SOAP', 'IDoc', 'JDBC', 'ProcessDirect', 'RFC', 'JMS', 'AMQP'] as AdapterType[]) {
        for (const direction of ['Sender', 'Receiver'] as AdapterDirection[]) {
            const requirements = ADAPTER_REQUIREMENTS[adapterType]?.[direction];
            if (!requirements) {
                continue;
            }

            adapters.push({
                type: adapterType,
                direction,
                displayName: `${adapterType} ${direction}`,
                requiredProperties: requirements.required,
                optionalProperties: requirements.optional,
                example: requirements.example,
                notes: requirements.notes
            });
        }
    }

    return {
        components,
        adapters,
        resources: ['groovy', 'mapping', 'xsd', 'xslt'],
        environmentInputs: 'Endpoint URLs/hosts (url, address, host), credential names (credentialName), keystore aliases (privateKeyAlias) and JDBC data source aliases (dataSourceAlias) are ENVIRONMENT-SPECIFIC. Only fill them in when the user\'s request states the exact value. Otherwise leave them as an empty string "" -- NEVER invent a URL, host, credential or alias name. The user selects real values from their tenant after generation. Still set "authentication" (e.g. "Basic", "OAuth2") so the right kind of credential is requested.',
        flowProperties: {
            'receiver': 'OPTIONAL. Omit it when the flow calls its target system mid-flow with an HttpCall/JdbcCall/ProcessDirectCall (Request Reply) and then simply ends -- the End event then has no receiver channel, exactly as SAP models it.',
            'startEventName': 'Display name of the Start event (default "Start"), e.g. "Start 1"',
            'endEventName': 'Display name of the End event (default "End")'
        }
    };
}
