import { Component } from "./Component";
import {
    GroovyScriptGenerationOptions,
    MplCustomHeaderInput,
    GroovyInputValidationConfig,
    GroovyResponseProcessingConfig,
    generateGroovyScript,
    validateGroovyGenerationOptions
} from "./GroovyScriptGenerator";

/**
 * GroovyScript - User-friendly API for SAP Groovy Script component
 *
 * Groovy Script is a processing component that executes Groovy code
 * to transform message content, set headers, or implement custom logic.
 *
 * In SAP Integration Suite:
 * - BPMN element: <callActivity activityType="Script">
 * - SAP uses subActivityType="GroovyScript" to distinguish from JavaScript
 * - Requires external .groovy file packaged in script/ directory
 * - Script has access to message context, headers, properties, and MPL messageLogFactory
 *
 * Architecture:
 * - This class extends Component with Groovy-specific defaults
 * - Registry metadata provides BPMN mapping and SAP properties
 * - Resource packaging handled by IflowPackager
 * - Optional scriptConfig / generatedScriptContent allows declarative generation of
 *   MPL custom headers, input validation, and downstream response processing without
 *   polluting BPMN <ifl:property> elements
 */
export class GroovyScript extends Component {

    /** Optional declarative script generation / MPL instrumentation config (never serialized to BPMN properties). */
    public readonly scriptConfig?: GroovyScriptGenerationOptions;

    /** Optional inline/generated script content attached directly to this component. */
    public readonly scriptContent?: string;

    constructor(
        name: string,
        scriptName: string,
        additionalProperties: Record<string, any> = {},
        id?: string,
        scriptConfig?: GroovyScriptGenerationOptions,
        scriptContent?: string
    ) {
        // Use provided ID or generate unique ID
        const componentId = id || `Script_${Date.now()}`;

        // Strip any accidental "script/" prefix from BPMN property — SAP expects bare filename.
        const cleanScriptName = scriptName.replace(/^\/?script\//, '');

        // SAP property key is "script" NOT "scriptReference"
        // Evidence: IPRO_PRODUCT_HTTP.iflw line 739
        // Script value is filename only, NOT full path
        const properties = {
            script: cleanScriptName,
            ...additionalProperties
        };

        // Create Component with ScriptCollection type (registry key)
        // Registry metadata will inject: activityType="Script", subActivityType="GroovyScript",
        // cmdVariantUri, componentVersion, scriptFunction, scriptBundleId
        super(componentId, name, "ScriptCollection", properties);

        if (scriptConfig) {
            validateGroovyGenerationOptions(scriptConfig);
            this.scriptConfig = scriptConfig;
        }
        this.scriptContent = scriptContent;
    }

    /**
     * Convenience factory for a GroovyScript step that logs SAP CPI MPL custom headers
     * (and optionally sets Camel message headers and exchange properties).
     */
    static withMplHeaders(
        name: string,
        scriptName: string,
        mplCustomHeaders: MplCustomHeaderInput,
        options: Omit<GroovyScriptGenerationOptions, 'mplCustomHeaders'> = {},
        id?: string
    ): GroovyScript {
        return new GroovyScript(name, scriptName, {}, id, {
            ...options,
            mplCustomHeaders
        });
    }

    /**
     * Convenience factory for a reusable query-parameter input-validation Groovy step.
     */
    static inputValidator(
        name: string,
        scriptName: string,
        inputValidation: GroovyInputValidationConfig,
        options: Omit<GroovyScriptGenerationOptions, 'inputValidation'> = {},
        id?: string
    ): GroovyScript {
        return new GroovyScript(name, scriptName, {}, id, {
            ...options,
            inputValidation
        });
    }

    /**
     * Convenience factory for a reusable downstream JSON response-processing Groovy step.
     */
    static responseProcessor(
        name: string,
        scriptName: string,
        responseProcessing: GroovyResponseProcessingConfig,
        options: Omit<GroovyScriptGenerationOptions, 'responseProcessing'> = {},
        id?: string
    ): GroovyScript {
        return new GroovyScript(name, scriptName, {}, id, {
            ...options,
            responseProcessing
        });
    }

    /**
     * Returns true if this component carries declarative script generation or inline content.
     */
    public hasScriptGenerationConfig(): boolean {
        return !!(this.scriptContent || (this.scriptConfig && (
            this.scriptConfig.mplCustomHeaders !== undefined ||
            this.scriptConfig.setHeaders !== undefined ||
            this.scriptConfig.setProperties !== undefined ||
            this.scriptConfig.inputValidation !== undefined ||
            this.scriptConfig.responseProcessing !== undefined
        )));
    }

    /**
     * Generates the Groovy script body when `scriptConfig` or `scriptContent` is set.
     */
    public generateScript(): string | undefined {
        if (this.scriptContent) {
            return this.scriptContent;
        }
        if (this.scriptConfig) {
            return generateGroovyScript(this.scriptConfig);
        }
        return undefined;
    }

    /**
     * Gets the script filename
     *
     * @returns The Groovy script filename (e.g., "transform.groovy")
     */
    public getScriptName(): string {
        return this.properties.script as string;
    }

    /**
     * Updates the script filename (used when disambiguating colliding generated script names).
     * @internal
     */
    public setScriptName(scriptName: string): void {
        this.properties.script = scriptName.replace(/^\/?script\//, '');
    }

    /**
     * Gets the script reference path
     *
     * @returns The full script reference path (e.g., "script/transform.groovy")
     */
    public getScriptReference(): string {
        return `script/${this.properties.script}` as string;
    }
}
