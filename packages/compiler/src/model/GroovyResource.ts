import { Resource } from "./Resource";
import {
    GroovyScriptGenerationOptions,
    MplCustomHeaderInput,
    GroovyAssignmentInput,
    augmentGroovyScriptWithMpl,
    generateGroovyScript,
    validateGroovyGenerationOptions
} from "./GroovyScriptGenerator";

export interface GroovyResourceOptions {
    mplCustomHeaders?: MplCustomHeaderInput;
    setHeaders?: GroovyAssignmentInput;
    setProperties?: GroovyAssignmentInput;
}

/**
 * GroovyResource - Represents a Groovy script artifact
 *
 * Groovy scripts are external files referenced by GroovyScript components.
 * They are packaged in the Integration Flow bundle under the script/ directory.
 */
export class GroovyResource implements Resource {

    public readonly type: string = "groovy";
    public readonly name: string;
    public readonly content?: string;
    public readonly filePath?: string;
    public readonly options?: GroovyResourceOptions;

    constructor(
        name: string,
        content?: string,
        filePath?: string,
        options?: GroovyResourceOptions
    ) {
        if (!name.endsWith('.groovy')) {
            throw new Error(`Groovy script name must end with .groovy: ${name}`);
        }

        if (!content && !filePath) {
            throw new Error(`GroovyResource must have either content or filePath: ${name}`);
        }

        if (options) {
            validateGroovyGenerationOptions(options);
        }

        this.name = name;
        this.content = content;
        this.filePath = filePath;
        this.options = options;
    }

    /**
     * Creates a GroovyResource purely from declarative MPL/header/property/validation/response options.
     */
    static fromOptions(name: string, options: GroovyScriptGenerationOptions): GroovyResource {
        const script = generateGroovyScript(options);
        return new GroovyResource(name, script);
    }

    /**
     * Gets the script content
     *
     * Returns inline content if available, otherwise reads from filePath.
     * If `options` (MPL custom headers, headers, properties) were provided,
     * instruments the script cleanly before returning.
     *
     * @returns Script content as string
     * @throws Error if filePath doesn't exist
     */
    public getContent(): string {
        let rawContent: string;
        if (this.content) {
            rawContent = this.content;
        } else if (this.filePath) {
            const fs = require('fs');
            if (!fs.existsSync(this.filePath)) {
                throw new Error(`Groovy script file not found: ${this.filePath}`);
            }
            rawContent = fs.readFileSync(this.filePath, 'utf-8');
        } else {
            throw new Error(`GroovyResource has no content or filePath: ${this.name}`);
        }

        if (this.options && (
            this.options.mplCustomHeaders !== undefined ||
            this.options.setHeaders !== undefined ||
            this.options.setProperties !== undefined
        )) {
            return augmentGroovyScriptWithMpl(rawContent, this.options);
        }

        return rawContent;
    }

    /**
     * Gets the package path for this resource
     *
     * Returns the path where this resource should be placed in the ZIP bundle.
     *
     * @returns Package path (e.g., "src/main/resources/script/transform.groovy")
     */
    public getPackagePath(): string {
        return `src/main/resources/script/${this.name}`;
    }

    /**
     * Gets the BPMN reference path
     *
     * Returns the path used to reference this resource from BPMN XML.
     *
     * @returns BPMN reference path (e.g., "script/transform.groovy")
     */
    public getBpmnReference(): string {
        return `script/${this.name}`;
    }
}
