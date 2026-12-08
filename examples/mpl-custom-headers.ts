/**
 * Example: SAP CPI iFlow with MPL Custom Headers, Input Validation, and Downstream JSON Processing
 *
 * Demonstrates compiling a complete SAP Integration Suite iFlow from declarative JSON
 * using the compiler's reusable GroovyScript capabilities:
 * - Structured query parameter extraction and URL decoding
 * - Independent Message Processing Log (MPL) custom headers, Camel message headers, and exchange properties
 * - Conditional routing for validation errors (HTTP 422) vs downstream API calls
 * - Downstream HTTP Request-Reply with throwExceptionOnFailure=false
 * - Downstream JSON response processing with BigDecimal calculation and MPL status/error headers
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromJson, validate, compileToZip } from '../packages/compiler/src';
import type { IFlowJson } from '../packages/compiler/src';

const flowJson: IFlowJson = {
    name: 'OrderQuoteExample',
    sender: {
        type: 'HTTPS',
        config: {
            address: '/order-quote',
            authorizationType: 'role',
            userRole: 'ESBMessaging.send',
            xsrfProtection: false,
        },
    },
    components: [
        {
            id: 'validateInput',
            type: 'GroovyScript',
            config: {
                name: 'Validate Input and Log MPL',
                scriptName: 'validateInput.groovy',
                inputValidation: {
                    sourceHeader: 'CamelHttpQuery',
                    requiredParams: ['quantity', 'sourceCode', 'targetCode'],
                    urlDecode: true,
                    rejectEmpty: true,
                    setHeaders: true,
                    setProperties: true,
                    errorProperty: 'error',
                    errorMessageProperty: 'errorMessage',
                    logToMpl: true,
                    mplCustomHeaders: [
                        { name: 'flowStep', source: 'constant', value: 'validate-input' },
                    ],
                },
            },
        },
        {
            id: 'inputRouter',
            type: 'Router',
            config: {
                name: 'Check Validation',
                routes: [
                    {
                        name: 'valid',
                        condition: "${property.error} = 'false'",
                        target: 'quoteHttpCall',
                    },
                ],
                defaultRoute: {
                    name: 'invalid',
                    target: 'validationErrorResponse',
                },
            },
        },
        {
            id: 'validationErrorResponse',
            type: 'ContentModifier',
            config: {
                name: 'Validation Error Response',
                headers: [
                    { name: 'Content-Type', value: 'application/json' },
                    { name: 'CamelHttpResponseCode', value: '422' },
                    { name: 'CamelHttpResponseText', value: 'Unprocessable Content' },
                ],
                bodyType: 'expression',
                wrapContent: '{\n  "error": "${property.errorMessage}"\n}',
            },
        },
        {
            id: 'quoteHttpCall',
            type: 'HttpCall',
            config: {
                name: 'Fetch Quote Rate',
                url: 'https://api.example.com/rates?base=${header.sourceCode}',
                method: 'GET',
                authentication: 'None',
                timeout: 60000,
                throwExceptionOnFailure: false,
            },
        },
        {
            id: 'processQuoteResponse',
            type: 'GroovyScript',
            config: {
                name: 'Process Downstream Response',
                scriptName: 'processResponse.groovy',
                responseProcessing: {
                    parseJsonAsReader: true,
                    statusCheck: {
                        field: 'result',
                        successValue: 'success',
                        errorValue: 'error',
                        errorDetailField: 'error-type',
                    },
                    requiredProperties: ['quantity', 'targetCode'],
                    mapLookups: [
                        {
                            variableName: 'unitRate',
                            responseMapField: 'rates',
                            keyProperty: 'targetCode',
                            caseInsensitive: true,
                            notFoundErrorType: 'unsupported-code',
                        },
                    ],
                    calculations: [
                        {
                            outputField: 'totalAmount',
                            operation: 'multiply',
                            left: { source: 'property', key: 'quantity' },
                            right: { source: 'variable', key: 'unitRate' },
                            invalidNumberErrorType: 'invalid-quantity',
                        },
                    ],
                    outputFields: [
                        { outputField: 'success', source: 'constant', key: 'true' },
                        { outputField: 'result', source: 'variable', key: 'totalAmount' },
                    ],
                    errorProperty: 'error',
                    errorMessageProperty: 'errorMessage',
                    successHeader: 'success',
                    responseContentType: 'application/json',
                    errorBodyFormat: 'message',
                    logToMpl: true,
                    mplCustomHeaders: [
                        { name: 'flowStep', source: 'constant', value: 'process-response' },
                    ],
                },
            },
        },
        {
            id: 'responseRouter',
            type: 'Router',
            config: {
                name: 'Check API Result',
                routes: [
                    {
                        name: 'ok',
                        condition: "${header.success} = 'true'",
                        target: 'EndEvent',
                    },
                ],
                defaultRoute: {
                    name: 'apiError',
                    target: 'apiErrorResponse',
                },
            },
        },
        {
            id: 'apiErrorResponse',
            type: 'ContentModifier',
            config: {
                name: 'API Error Response',
                headers: [
                    { name: 'Content-Type', value: 'application/json' },
                    { name: 'CamelHttpResponseCode', value: '400' },
                    { name: 'CamelHttpResponseText', value: 'Bad Request' },
                ],
                bodyType: 'expression',
                wrapContent: '{\n  "error": "${property.errorMessage}"\n}',
            },
        },
    ],
    connections: [
        { from: 'sender', to: 'validateInput' },
        { from: 'validateInput', to: 'inputRouter' },
        { from: 'inputRouter', to: 'quoteHttpCall' },
        { from: 'inputRouter', to: 'validationErrorResponse' },
        { from: 'validationErrorResponse', to: 'EndEvent' },
        { from: 'quoteHttpCall', to: 'processQuoteResponse' },
        { from: 'processQuoteResponse', to: 'responseRouter' },
        { from: 'responseRouter', to: 'EndEvent' },
        { from: 'responseRouter', to: 'apiErrorResponse' },
        { from: 'apiErrorResponse', to: 'EndEvent' },
    ],
};

async function run() {
    const flow = fromJson(flowJson);
    const validation = validate(flow);
    console.log('Validation:', JSON.stringify(validation));
    if (!validation.valid) {
        process.exit(1);
    }

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpl-example-'));
    const zipPath = path.join(outDir, 'OrderQuoteExample.zip');
    const zipBuffer = await compileToZip(flow);
    fs.writeFileSync(zipPath, zipBuffer);

    console.log('Generated ZIP:', zipPath, `(${zipBuffer.length} bytes)`);
    console.log('KEEP_DIR=' + outDir);
}

run().catch(err => {
    console.error(err);
    process.exit(1);
});
