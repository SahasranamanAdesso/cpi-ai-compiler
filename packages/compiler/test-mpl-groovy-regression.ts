/**
 * Regression test - SAP CPI MPL Custom Headers, Groovy Logging, Input Validation,
 * Downstream Response Processing, and Conditional Error Routing
 *
 * Reference evidence: Russhard_CurrencyConverter.zip
 *   - script1.groovy: CamelHttpQuery parsing, URL decoding, required param checks,
 *     message headers + exchange properties, error/errorMessage, and null-safe
 *     messageLogFactory.getMessageLog(message) -> addCustomHeaderProperty(...)
 *   - script2.groovy: Reader-based JsonSlurper parsing, response validation,
 *     exchange property checks, BigDecimal math, JsonOutput.toJson, success/error
 *     indicators, and null-safe MPL custom headers
 *   - Russhard_CurrencyConverter.iflw: two GroovyScript steps, two ExclusiveGateways
 *     ("Check input", "Check response"), mid-flow HttpCall (throwExceptionOnFailure=false),
 *     422 Unprocessable Content and 400 Bad Request ContentModifiers, and 3 incoming
 *     sequence flows into EndEvent_2
 *
 * Covers all 16 regression requirements:
 *   1. One MPL custom header
 *   2. Multiple MPL custom headers
 *   3. Dynamic values (property, header, body, expression)
 *   4. Missing & empty values (null-safe fallbacks + input validation)
 *   5. error and errorMessage properties
 *   6. Success indicators
 *   7. Null-safe message logging (if (messageLog != null))
 *   8. Multiple GroovyScript activities in one iFlow
 *   9. Duplicate script filenames (auto-disambiguation & duplicate resources[] error)
 *  10. Correct Groovy resource packaging (src/main/resources/script/*.groovy)
 *  11. Correct .iflw script references
 *  12. Input-validation routing (422 error branch + success branch)
 *  13. Downstream-response routing (400 error branch + direct-to-EndEvent success branch)
 *  14. Error response generation (headers + expression JSON body)
 *  15. Complete ZIP generation & reference comparison
 *  16. Backward compatibility (raw GroovyScript + GroovyResource & independent stores)
 */

import * as fs from 'fs';
import * as path from 'path';
import {
    fromJson,
    validate,
    compileToZip,
    compileToZipWithReport,
    getCapabilities,
    IFlow,
    IFlowJson,
    HttpAdapter,
    GroovyScript,
    GroovyResource,
    generateGroovyScript,
    augmentGroovyScriptWithMpl
} from './src/index';
import { listZipEntries, readZipEntry } from './scripts/inspectZip';

let failures = 0;

function assert(condition: boolean, message: string): void {
    if (condition) {
        console.log(`  PASS: ${message}`);
    } else {
        console.error(`  FAIL: ${message}`);
        failures++;
    }
}

async function main(): Promise<void> {
    console.log('=== Regression: SAP CPI MPL Custom Headers, Groovy Logging & Error Routing ===\n');

    // ------------------------------------------------------------------
    // [1] One MPL custom header + null-safe logging + independent stores
    // ------------------------------------------------------------------
    console.log('[1] Single MPL custom header + null-safe messageLog + independent header/property');
    const singleMplFlow = fromJson({
        name: 'SingleMplHeaderFlow',
        sender: { type: 'HTTPS', config: { address: '/mpl/single' } },
        receiver: { type: 'HTTP', config: { url: 'https://example.com/target', authentication: 'None' } },
        components: [
            {
                id: 'logStep',
                type: 'GroovyScript',
                config: {
                    name: 'Log Correlation Id',
                    scriptName: 'logSingle.groovy',
                    setHeaders: { 'X-Trace-Header': '${header.X-Correlation-Id}' },
                    setProperties: { traceProp: '${header.X-Correlation-Id}' },
                    mplCustomHeaders: [
                        { name: 'correlationId', source: 'header', key: 'X-Correlation-Id', defaultValue: 'none' }
                    ]
                }
            }
        ],
        connections: [
            { from: 'sender', to: 'logStep' },
            { from: 'logStep', to: 'receiver' }
        ]
    });

    const singleVal = validate(singleMplFlow);
    assert(singleVal.valid, `single MPL header flow validates (errors: ${JSON.stringify(singleVal.errors)})`);
    const singleZip = await compileToZip(singleMplFlow);
    const singleEntries = listZipEntries(singleZip);
    assert(singleEntries.includes('src/main/resources/script/logSingle.groovy'), 'script/logSingle.groovy packaged in ZIP');

    const singleScript = readZipEntry(singleZip, 'src/main/resources/script/logSingle.groovy').toString('utf-8');
    assert(singleScript.includes('def messageLog = messageLogFactory.getMessageLog(message)'), 'uses messageLogFactory.getMessageLog(message)');
    assert(singleScript.includes('if (messageLog != null)'), 'null-safe messageLog check present');
    assert(singleScript.includes('messageLog.addCustomHeaderProperty("correlationId",'), 'adds custom MPL header "correlationId"');
    assert(singleScript.includes('message.getHeader("X-Correlation-Id", String)'), 'reads dynamic Camel header X-Correlation-Id');
    assert(singleScript.includes('message.setHeader("X-Trace-Header",'), 'preserves independent Camel message.setHeader()');
    assert(singleScript.includes('message.setProperty("traceProp",'), 'preserves independent exchange message.setProperty()');

    const singleIflw = readZipEntry(singleZip, 'src/main/resources/scenarioflows/integrationflow/SingleMplHeaderFlow.iflw').toString('utf-8');
    assert(/<key>script<\/key>\s*<value>logSingle\.groovy<\/value>/.test(singleIflw), '.iflw references logSingle.groovy');
    assert(!singleIflw.includes('mplCustomHeaders'), 'compiler-only mplCustomHeaders config does not leak into BPMN XML');

    // ------------------------------------------------------------------
    // [2] Multiple MPL custom headers & dynamic sources (property, header, body, constant)
    // ------------------------------------------------------------------
    console.log('\n[2] Multiple MPL custom headers & dynamic value sources');
    const multiHeaderScript = generateGroovyScript({
        setHeaders: [
            { name: 'Content-Type', source: 'constant', value: 'application/json' },
            { name: 'X-Source-System', source: 'property', key: 'sourceSystem', defaultValue: 'UNKNOWN' }
        ],
        setProperties: [
            { name: 'payloadSnapshot', source: 'body', defaultValue: '' }
        ],
        mplCustomHeaders: [
            { name: 'amount', source: 'property', key: 'amount' },
            { name: 'currencySource', source: 'header', key: 'currencySource', defaultValue: '' },
            { name: 'rawBody', source: 'body', defaultValue: '' },
            { name: 'staticTag', source: 'constant', value: 'v1' },
            'error',
            'errorMessage'
        ]
    });
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("amount", (message.getProperty("amount")?.toString() ?: ""))'), 'dynamic property MPL header with empty fallback');
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("currencySource", (message.getHeader("currencySource", String)?.toString() ?: ""))'), 'dynamic header MPL header');
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("rawBody", (message.getBody(String.class)?.toString() ?: ""))'), 'dynamic body MPL header');
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("staticTag", "v1")'), 'constant MPL header');
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("error",'), 'error indicator MPL header');
    assert(multiHeaderScript.includes('messageLog.addCustomHeaderProperty("errorMessage",'), 'errorMessage MPL header');

    // ------------------------------------------------------------------
    // [3] Duplicate script names & resource collision protections
    // ------------------------------------------------------------------
    console.log('\n[3] Duplicate script filenames & resource collision handling');
    const dupScriptFlow = fromJson({
        name: 'DuplicateScriptFlow',
        sender: { type: 'HTTPS', config: { address: '/dup-script' } },
        receiver: { type: 'HTTP', config: { url: 'https://example.com', authentication: 'None' } },
        components: [
            {
                id: 'g1',
                type: 'GroovyScript',
                config: {
                    name: 'Step 1',
                    scriptName: 'shared.groovy',
                    mplCustomHeaders: ['step1Header']
                }
            },
            {
                id: 'g2',
                type: 'GroovyScript',
                config: {
                    name: 'Step 2',
                    scriptName: 'shared.groovy',
                    mplCustomHeaders: ['step2Header']
                }
            }
        ],
        connections: [
            { from: 'sender', to: 'g1' },
            { from: 'g1', to: 'g2' },
            { from: 'g2', to: 'receiver' }
        ]
    });
    const dupScriptVal = validate(dupScriptFlow);
    assert(dupScriptVal.valid, 'flow with colliding auto-generated scriptNames validates cleanly after disambiguation');
    const dupScriptZip = await compileToZip(dupScriptFlow);
    const dupZipEntries = listZipEntries(dupScriptZip);
    assert(dupZipEntries.includes('src/main/resources/script/shared.groovy'), 'first auto-generated script keeps shared.groovy');
    assert(dupZipEntries.includes('src/main/resources/script/shared_2.groovy'), 'second auto-generated script disambiguated to shared_2.groovy');
    const dupIflw = readZipEntry(dupScriptZip, 'src/main/resources/scenarioflows/integrationflow/DuplicateScriptFlow.iflw').toString('utf-8');
    assert(dupIflw.includes('<value>shared.groovy</value>') && dupIflw.includes('<value>shared_2.groovy</value>'), '.iflw references both distinct filenames');

    let dupResThrew = false;
    try {
        fromJson({
            name: 'DupResourceErr',
            sender: { type: 'HTTPS', config: { address: '/x' } },
            receiver: { type: 'HTTP', config: { url: 'https://example.com', authentication: 'None' } },
            components: [{ id: 'g', type: 'GroovyScript', config: { name: 'G', scriptName: 'a.groovy' } }],
            resources: [
                { type: 'groovy', name: 'a.groovy', content: 'def Message processData(Message m){ return m }' },
                { type: 'groovy', name: 'a.groovy', content: 'def Message processData(Message m){ return m }' }
            ]
        });
    } catch {
        dupResThrew = true;
    }
    assert(dupResThrew, 'duplicate resources[] entry with identical type/name is rejected');

    // ------------------------------------------------------------------
    // [4] Invalid MPL / GroovyScript configs rejected
    // ------------------------------------------------------------------
    console.log('\n[4] Invalid MPL / GroovyScript configurations rejected');
    const invalidConfigs: Array<{ label: string; config: Record<string, any> }> = [
        { label: 'empty MPL header name', config: { name: 'Bad', scriptName: 'bad.groovy', mplCustomHeaders: [''] } },
        { label: 'invalid MPL source', config: { name: 'Bad', scriptName: 'bad.groovy', mplCustomHeaders: [{ name: 'h', source: 'invalidStore' }] } },
        { label: 'inputValidation without requiredParams array', config: { name: 'Bad', scriptName: 'bad.groovy', inputValidation: { sourceHeader: 'CamelHttpQuery' } } },
        { label: 'responseProcessing with invalid calculation op', config: { name: 'Bad', scriptName: 'bad.groovy', responseProcessing: { calculations: [{ outputField: 'x', operation: 'pow', left: { source: 'constant', key: '1' }, right: { source: 'constant', key: '2' } }] } } }
    ];
    for (const tc of invalidConfigs) {
        let threw = false;
        try {
            fromJson({
                name: 'InvalidGroovy',
                sender: { type: 'HTTPS', config: { address: '/bad' } },
                receiver: { type: 'HTTP', config: { url: 'https://example.com', authentication: 'None' } },
                components: [{ id: 'g', type: 'GroovyScript', config: tc.config }]
            });
        } catch {
            threw = true;
        }
        assert(threw, `rejected: ${tc.label}`);
    }

    // ------------------------------------------------------------------
    // [5] End-to-End Multi-Script Validation, Response Processing & Error Routing
    //     Reproducing Russhard_CurrencyConverter structure generically
    // ------------------------------------------------------------------
    console.log('\n[5] End-to-end Russhard_CurrencyConverter equivalent via generic compiler capabilities');
    const russhardStyleJson: IFlowJson = {
        name: 'CurrencyConverterGeneric',
        sender: {
            type: 'HTTPS',
            config: {
                name: 'HTTPS',
                address: '/russhard/currencyConverter',
                userRole: 'ESBMessaging_Russhard.send',
                maximumBodySize: 40
            }
        },
        components: [
            {
                id: 'validateInput',
                type: 'GroovyScript',
                config: {
                    name: 'Convert query and write custom headers',
                    scriptName: 'script1.groovy',
                    inputValidation: {
                        sourceHeader: 'CamelHttpQuery',
                        requiredParams: ['currencySource', 'currencyTarget', 'amount'],
                        urlDecode: true,
                        rejectEmpty: true,
                        setHeaders: true,
                        setProperties: true,
                        errorProperty: 'error',
                        errorMessageProperty: 'errorMessage',
                        logToMpl: true
                    }
                }
            },
            {
                id: 'inputRouter',
                type: 'Router',
                config: {
                    name: 'Check input',
                    routes: [
                        { name: 'success', condition: "${property.error} = 'false'", target: 'callApi' }
                    ],
                    defaultRoute: { name: 'error', target: 'inputErrorMsg' }
                }
            },
            {
                id: 'inputErrorMsg',
                type: 'ContentModifier',
                config: {
                    name: 'Input error message',
                    bodyType: 'expression',
                    headers: [
                        { name: 'CamelHttpResponseText', value: 'Unprocessable Content' },
                        { name: 'CamelHttpResponseCode', value: '422' },
                        { name: 'Content-Type', value: 'application/json' }
                    ],
                    wrapContent: '{ "success": false, "message": "${property.errorMessage}" }'
                }
            },
            {
                id: 'callApi',
                type: 'HttpCall',
                config: {
                    name: 'Get currency conversions',
                    url: 'https://open.er-api.com/v6/latest/${property.currencySource}',
                    method: 'GET',
                    authentication: 'None',
                    throwExceptionOnFailure: false
                }
            },
            {
                id: 'readResults',
                type: 'GroovyScript',
                config: {
                    name: 'Read results',
                    scriptName: 'script2.groovy',
                    responseProcessing: {
                        parseJsonAsReader: true,
                        statusCheck: {
                            field: 'result',
                            successValue: 'success',
                            errorValue: 'error',
                            errorDetailField: 'error-type'
                        },
                        requiredProperties: ['currencySource', 'currencyTarget', 'amount'],
                        mapLookups: [
                            {
                                variableName: 'sourceRate',
                                responseMapField: 'rates',
                                keyProperty: 'currencySource',
                                caseInsensitive: true,
                                baseField: 'base_code',
                                defaultToOneWhenMatchesBase: true,
                                notFoundErrorType: 'unsupported-code'
                            },
                            {
                                variableName: 'targetRate',
                                responseMapField: 'rates',
                                keyProperty: 'currencyTarget',
                                caseInsensitive: true,
                                notFoundErrorType: 'unsupported-code'
                            }
                        ],
                        calculations: [
                            {
                                outputField: 'convertedTemp',
                                operation: 'multiply',
                                left: { source: 'property', key: 'amount' },
                                right: { source: 'variable', key: 'targetRate' },
                                invalidNumberErrorType: 'invalid-amount'
                            },
                            {
                                outputField: 'targetAmount',
                                operation: 'divide',
                                left: { source: 'variable', key: 'convertedTemp' },
                                right: { source: 'variable', key: 'sourceRate' },
                                invalidNumberErrorType: 'invalid-amount'
                            }
                        ],
                        outputFields: [
                            { outputField: 'sourceCurrency', source: 'property', key: 'currencySource' },
                            { outputField: 'targetCurrency', source: 'property', key: 'currencyTarget' },
                            { outputField: 'sourceAmount', source: 'property', key: 'amount' },
                            { outputField: 'targetAmount', source: 'variable', key: 'targetAmount' }
                        ],
                        errorProperty: 'error',
                        errorMessageProperty: 'errorMessage',
                        successHeader: 'success',
                        responseContentType: 'application/json',
                        errorBodyFormat: 'errorType',
                        logToMpl: true
                    }
                }
            },
            {
                id: 'responseRouter',
                type: 'Router',
                config: {
                    name: 'Check response',
                    routes: [
                        { name: 'success', condition: "${property.error} = 'false'", target: 'EndEvent' }
                    ],
                    defaultRoute: { name: 'error', target: 'httpErrorMsg' }
                }
            },
            {
                id: 'httpErrorMsg',
                type: 'ContentModifier',
                config: {
                    name: 'HTTP call error message',
                    bodyType: 'expression',
                    headers: [
                        { name: 'CamelHttpResponseText', value: 'Bad Request' },
                        { name: 'CamelHttpResponseCode', value: '400' }
                    ],
                    wrapContent: '{ "success": false, "message": "${property.errorMessage}" }'
                }
            }
        ],
        connections: [
            { from: 'sender', to: 'validateInput' },
            { from: 'validateInput', to: 'inputRouter' },
            { from: 'inputRouter', to: 'callApi' },
            { from: 'inputRouter', to: 'inputErrorMsg' },
            { from: 'inputErrorMsg', to: 'EndEvent' },
            { from: 'callApi', to: 'readResults' },
            { from: 'readResults', to: 'responseRouter' },
            { from: 'responseRouter', to: 'EndEvent' },
            { from: 'responseRouter', to: 'httpErrorMsg' },
            { from: 'httpErrorMsg', to: 'EndEvent' }
        ]
    };

    const flow = fromJson(russhardStyleJson);
    const valResult = validate(flow);
    console.log('  validate():', JSON.stringify(valResult));
    assert(valResult.valid, 'Russhard-equivalent flow validates with zero errors');
    assert(valResult.warnings.length === 0, 'Russhard-equivalent flow produces zero warnings');

    const { zip, layout } = await compileToZipWithReport(flow);
    assert(zip.length > 0, 'ZIP buffer generated');
    assert(layout !== null && layout.iflows[0]?.status === 'arranged', `auto-arrange succeeded (status: ${layout?.iflows[0]?.status})`);

    const zipEntries = listZipEntries(zip).filter(e => !e.endsWith('/')).sort();
    assert(zipEntries.includes('META-INF/MANIFEST.MF'), 'ZIP has META-INF/MANIFEST.MF');
    assert(zipEntries.includes('.project'), 'ZIP has .project');
    assert(zipEntries.includes('metainfo.prop'), 'ZIP has metainfo.prop');
    assert(zipEntries.includes('src/main/resources/parameters.prop'), 'ZIP has parameters.prop');
    assert(zipEntries.includes('src/main/resources/parameters.propdef'), 'ZIP has parameters.propdef');
    assert(zipEntries.includes('src/main/resources/scenarioflows/integrationflow/CurrencyConverterGeneric.iflw'), 'ZIP has .iflw');
    assert(zipEntries.includes('src/main/resources/script/script1.groovy'), 'ZIP has script/script1.groovy');
    assert(zipEntries.includes('src/main/resources/script/script2.groovy'), 'ZIP has script/script2.groovy');

    const iflwXml = readZipEntry(zip, 'src/main/resources/scenarioflows/integrationflow/CurrencyConverterGeneric.iflw').toString('utf-8');
    const script1Groovy = readZipEntry(zip, 'src/main/resources/script/script1.groovy').toString('utf-8');
    const script2Groovy = readZipEntry(zip, 'src/main/resources/script/script2.groovy').toString('utf-8');

    // Verify script1.groovy semantics
    assert(script1Groovy.includes('URLDecoder.decode('), 'script1 uses URLDecoder.decode');
    assert(script1Groovy.includes('CamelHttpQuery'), 'script1 reads CamelHttpQuery');
    assert(script1Groovy.includes('IllegalArgumentException'), 'script1 catches invalid URL encoding');
    assert(script1Groovy.includes('message.setProperty(name, value)') && script1Groovy.includes('message.setHeader(name, value)'), 'script1 sets properties and headers');
    assert(script1Groovy.includes('message.setProperty("error", error)') && script1Groovy.includes('message.setProperty("errorMessage", errorMessage)'), 'script1 sets error and errorMessage properties');
    assert(script1Groovy.includes('messageLogFactory.getMessageLog(message)') && script1Groovy.includes('addCustomHeaderProperty'), 'script1 logs MPL custom headers null-safely');

    // Verify script2.groovy semantics
    assert(script2Groovy.includes('message.getBody(java.io.Reader)'), 'script2 streams body as java.io.Reader');
    assert(script2Groovy.includes('new JsonSlurper().parse(jsonReader)'), 'script2 parses JSON with JsonSlurper');
    assert(script2Groovy.includes('BigDecimal') && script2Groovy.includes('MathContext.DECIMAL128'), 'script2 uses BigDecimal with MathContext.DECIMAL128');
    assert(script2Groovy.includes('JsonOutput.toJson('), 'script2 formats JSON output via JsonOutput.toJson');
    assert(script2Groovy.includes('message.setHeader("success", success)'), 'script2 sets success header');
    assert(script2Groovy.includes('message.setProperty("error", error)') && script2Groovy.includes('message.setProperty("errorMessage", errorMessage)'), 'script2 sets error/errorMessage properties');
    assert(script2Groovy.includes('messageLog.addCustomHeaderProperty("success", success)'), 'script2 logs success indicator to MPL');
    assert(script2Groovy.includes('messageLog.addCustomHeaderProperty("error", error)'), 'script2 logs error indicator to MPL');
    assert(script2Groovy.includes('messageLog.addCustomHeaderProperty("errorMessage", errorMessage)'), 'script2 logs errorMessage to MPL');

    // Verify .iflw structure against Russhard_CurrencyConverter.iflw
    assert(iflwXml.includes('<key>script</key>') && iflwXml.includes('<value>script1.groovy</value>') && iflwXml.includes('<value>script2.groovy</value>'), '.iflw contains both script1.groovy and script2.groovy references');
    assert(!/<bpmn2:messageFlow[^>]*sourceRef="EndEvent_2"/.test(iflwXml), 'no End-event receiver messageFlow when mid-flow HttpCall is the only outbound call');
    assert(/<key>throwExceptionOnFailure<\/key>\s*<value>false<\/value>/.test(iflwXml), 'HttpCall messageFlow sets throwExceptionOnFailure=false');

    // Check all 3 incoming sequence flows on EndEvent_2
    const endIncomingMatches = [...iflwXml.matchAll(/<bpmn2:sequenceFlow id="([^"]+)"[^>]*targetRef="EndEvent_2"/g)];
    assert(endIncomingMatches.length === 3, `EndEvent_2 has 3 incoming sequence flows (inputErrorMsg, responseRouter success, httpErrorMsg) -- got ${endIncomingMatches.length}`);

    // Check inputRouter and responseRouter route names, conditions, and default attributes
    assert(/<bpmn2:exclusiveGateway default="[^"]+" id="inputRouter"/.test(iflwXml), 'inputRouter has default route attribute');
    assert(/<bpmn2:exclusiveGateway default="[^"]+" id="responseRouter"/.test(iflwXml), 'responseRouter has default route attribute');
    assert(/<bpmn2:sequenceFlow id="[^"]+" name="success" sourceRef="inputRouter" targetRef="callApi">[\s\S]*?\$\{property\.error\} = &apos;false&apos;/.test(iflwXml), 'inputRouter success route has condition ${property.error} = \'false\'');
    assert(/<bpmn2:sequenceFlow id="[^"]+" name="error" sourceRef="inputRouter" targetRef="inputErrorMsg">/.test(iflwXml), 'inputRouter default error route targets inputErrorMsg');
    assert(/<bpmn2:sequenceFlow id="[^"]+" name="success" sourceRef="responseRouter" targetRef="EndEvent_2">[\s\S]*?\$\{property\.error\} = &apos;false&apos;/.test(iflwXml), 'responseRouter success route goes directly to EndEvent_2 with condition');
    assert(/<bpmn2:sequenceFlow id="[^"]+" name="error" sourceRef="responseRouter" targetRef="httpErrorMsg">/.test(iflwXml), 'responseRouter default error route targets httpErrorMsg');

    // Check 422 & 400 error responses
    assert(iflwXml.includes('422') && iflwXml.includes('Unprocessable Content'), '422 Unprocessable Content headers present on inputErrorMsg');
    assert(iflwXml.includes('400') && iflwXml.includes('Bad Request'), '400 Bad Request headers present on httpErrorMsg');

    // ------------------------------------------------------------------
    // [6] Backward compatibility & augmenting raw GroovyScript + GroovyResource
    // ------------------------------------------------------------------
    console.log('\n[6] Backward compatibility + augmenting existing GroovyResource');
    const rawUserScript = `import com.sap.gateway.ip.core.customdev.util.Message\n\ndef Message processData(Message message) {\n    message.setProperty("customFlag", "yes")\n    return message\n}`;
    const augmented = augmentGroovyScriptWithMpl(rawUserScript, {
        setHeaders: { 'X-Processed': 'true' },
        mplCustomHeaders: ['customFlag']
    });
    assert(augmented.includes('message.setProperty("customFlag", "yes")'), 'raw user logic preserved');
    assert(augmented.includes('message.setHeader("X-Processed", "true")'), 'injected header assignment');
    assert(augmented.includes('messageLog.addCustomHeaderProperty("customFlag",'), 'injected MPL custom header');
    assert(augmented.indexOf('addCustomHeaderProperty') < augmented.indexOf('return message'), 'injected before return message');

    // Programmatic SDK convenience factories
    const progFlow = new IFlow('ProgrammaticMplFlow');
    progFlow.setSender(HttpAdapter.sender({ address: '/prog/mpl' }));
    progFlow.setReceiver(HttpAdapter.receiver({ url: 'https://example.com', authentication: 'None' }));
    const step = GroovyScript.withMplHeaders('Log Props', 'prog.groovy', ['orderId', { name: 'env', value: 'qa' }]);
    progFlow.addComponent(step);
    progFlow.addResource(GroovyResource.fromOptions('prog.groovy', step.scriptConfig!));
    const progVal = validate(progFlow);
    assert(progVal.valid, 'programmatic GroovyScript.withMplHeaders + GroovyResource.fromOptions validates');
    const progZip = await compileToZip(progFlow);
    assert(listZipEntries(progZip).includes('src/main/resources/script/prog.groovy'), 'programmatic script packaged in ZIP');

    // Capabilities check
    console.log('\n[7] Capabilities discovery');
    const caps = getCapabilities();
    const groovyCap = caps.components.find(c => c.type === 'GroovyScript');
    assert(!!groovyCap && 'mplCustomHeaders' in groovyCap.optionalProperties, 'GroovyScript capability advertises mplCustomHeaders');
    assert(!!groovyCap && 'inputValidation' in groovyCap.optionalProperties, 'GroovyScript capability advertises inputValidation');
    assert(!!groovyCap && 'responseProcessing' in groovyCap.optionalProperties, 'GroovyScript capability advertises responseProcessing');

    // Optional reference ZIP presence check (if available in scratch)
    const refIflwPath = path.join('C:', 'Users', 'anuj', '.gemini', 'antigravity', 'brain', 'ec49300b-0f3f-430d-ab2b-ea9c6fbcb6af', 'scratch', 'russhard_ref', 'src', 'main', 'resources', 'scenarioflows', 'integrationflow', 'Russhard_CurrencyConverter.iflw');
    if (fs.existsSync(refIflwPath)) {
        const refIflw = fs.readFileSync(refIflwPath, 'utf-8');
        const refCallActivities = (refIflw.match(/<bpmn2:callActivity /g) || []).length;
        const genCallActivities = (iflwXml.match(/<bpmn2:callActivity /g) || []).length;
        assert(refCallActivities === genCallActivities, `same number of CallActivities as reference (${refCallActivities} vs ${genCallActivities})`);
        const refGateways = (refIflw.match(/<bpmn2:exclusiveGateway /g) || []).length;
        const genGateways = (iflwXml.match(/<bpmn2:exclusiveGateway /g) || []).length;
        assert(refGateways === genGateways, `same number of ExclusiveGateways as reference (${refGateways} vs ${genGateways})`);
        const refServiceTasks = (refIflw.match(/<bpmn2:serviceTask /g) || []).length;
        const genServiceTasks = (iflwXml.match(/<bpmn2:serviceTask /g) || []).length;
        assert(refServiceTasks === genServiceTasks, `same number of ServiceTasks as reference (${refServiceTasks} vs ${genServiceTasks})`);
    }

    // ------------------------------------------------------------------
    // 8. LLM shorthand normalization (sourceField/keyExpression/targetProperty,
    //    field1/field2, binary expression, string outputFields, deduplication)
    // ------------------------------------------------------------------
    console.log('\n[8] LLM shorthand normalization & property persistence');
    const llmShorthandFlow = fromJson({
        name: 'CurrencyConverterLlmShorthand',
        sender: { type: 'HTTPS', config: { address: '/currency' } },
        components: [
            {
                id: 'validateInput',
                type: 'GroovyScript',
                config: {
                    name: 'Validate Input',
                    scriptName: 'validateInput.groovy',
                    inputValidation: {
                        requiredParams: ['amount', 'currencySource', 'currencyTarget'],
                        urlDecode: true,
                        rejectEmpty: true,
                        successIndicator: 'success',
                        logToMpl: true,
                        mplCustomHeaders: ['amount', 'currencySource', 'currencyTarget'],
                        setHeaders: ['amount', 'currencySource', 'currencyTarget'] as any
                    }
                }
            },
            {
                id: 'routerValidation',
                type: 'Router',
                config: {
                    name: 'Check Input Validity',
                    routes: [{ name: 'invalidInput', condition: "${property.error} = 'true'", target: 'errorResponse' }],
                    defaultRoute: { name: 'validInput', target: 'httpCall' }
                }
            },
            {
                id: 'errorResponse',
                type: 'ContentModifier',
                config: {
                    name: 'Build Input Error Response',
                    headers: [{ name: 'Content-Type', value: 'application/json' }],
                    bodyType: 'expression',
                    wrapContent: '{"error": true, "message": "${property.errorMessage}"}'
                }
            },
            {
                id: 'httpCall',
                type: 'HttpCall',
                config: {
                    name: 'Get Exchange Rate',
                    url: 'https://open.er-api.com/v6/latest/${header.currencySource}',
                    method: 'GET',
                    authentication: 'None',
                    throwExceptionOnFailure: false
                }
            },
            {
                id: 'processResponse',
                type: 'GroovyScript',
                config: {
                    name: 'Process Exchange Rate Response',
                    scriptName: 'processResponse.groovy',
                    responseProcessing: {
                        parseJsonAsReader: true,
                        statusCheck: { field: 'result', successValue: 'success', errorDetailField: 'error-type' },
                        mapLookups: [
                            { sourceField: 'rates', keyExpression: '${header.currencyTarget}', targetProperty: 'rate' } as any
                        ],
                        calculations: [
                            { operation: 'multiply', field1: '${header.amount}', field2: '${property.rate}', targetProperty: 'convertedAmount' } as any
                        ],
                        outputFields: ['convertedAmount', 'rate'] as any,
                        errorProperty: 'error',
                        errorMessageProperty: 'errorMessage',
                        successHeader: 'success',
                        logToMpl: true,
                        mplCustomHeaders: ['convertedAmount', 'rate', 'error', 'errorMessage']
                    }
                }
            },
            {
                id: 'routerResult',
                type: 'Router',
                config: {
                    name: 'Check API Result',
                    routes: [{ name: 'apiError', condition: "${property.error} = 'true'", target: 'apiErrorResponse' }],
                    defaultRoute: { name: 'apiSuccess', target: 'successResponse' }
                }
            },
            {
                id: 'apiErrorResponse',
                type: 'ContentModifier',
                config: {
                    name: 'Build API Error Response',
                    headers: [{ name: 'Content-Type', value: 'application/json' }],
                    bodyType: 'expression',
                    wrapContent: '{"error": true, "message": "${property.errorMessage}"}'
                }
            },
            {
                id: 'successResponse',
                type: 'ContentModifier',
                config: {
                    name: 'Build Conversion Response',
                    headers: [{ name: 'Content-Type', value: 'application/json' }],
                    bodyType: 'expression',
                    wrapContent: '{"amount":"${header.amount}","rate":"${property.rate}","convertedAmount":"${property.convertedAmount}"}'
                }
            }
        ],
        connections: [
            { from: 'sender', to: 'validateInput' },
            { from: 'validateInput', to: 'routerValidation' },
            { from: 'routerValidation', to: 'errorResponse' },
            { from: 'routerValidation', to: 'httpCall' },
            { from: 'errorResponse', to: 'EndEvent' },
            { from: 'httpCall', to: 'processResponse' },
            { from: 'processResponse', to: 'routerResult' },
            { from: 'routerResult', to: 'apiErrorResponse' },
            { from: 'routerResult', to: 'successResponse' },
            { from: 'apiErrorResponse', to: 'EndEvent' },
            { from: 'successResponse', to: 'EndEvent' }
        ]
    });

    const llmVal = validate(llmShorthandFlow);
    assert(llmVal.valid, `LLM shorthand flow validates cleanly (${JSON.stringify(llmVal.errors)})`);
    const llmZipBuffer = await compileToZip(llmShorthandFlow);
    const llmScript1 = (readZipEntry(llmZipBuffer, 'src/main/resources/script/validateInput.groovy') || Buffer.from('')).toString('utf8');
    const llmScript2 = (readZipEntry(llmZipBuffer, 'src/main/resources/script/processResponse.groovy') || Buffer.from('')).toString('utf8');
    assert((llmScript1.match(/addCustomHeaderProperty\("error"/g) || []).length === 1, 'validateInput deduplicates auto-logged MPL header "error"');
    assert(llmScript2.includes('message.getHeader("currencyTarget"') && llmScript2.includes('message.setProperty("rate"'), 'processResponse resolves header lookup key and persists lookup rate property');
    assert(llmScript2.includes('computedFields.each { k, v -> message.setProperty('), 'processResponse persists calculated fields to exchange properties');
    assert((llmScript2.match(/addCustomHeaderProperty\("error"/g) || []).length === 1, 'processResponse deduplicates auto-logged MPL header "error"');
    assert(llmScript2.includes('addCustomHeaderProperty("convertedAmount"') && llmScript2.includes('addCustomHeaderProperty("rate"'), 'processResponse logs calculated/lookup custom MPL headers');

    const exprCalcScript = generateGroovyScript({
        responseProcessing: {
            calculations: [
                { targetProperty: 'totalCost', expression: 'amount * rate' } as any
            ]
        }
    });
    assert(exprCalcScript.includes('computedFields["totalCost"] = leftDec.multiply(rightDec, MathContext.DECIMAL128)'), 'binary expression calculation parses into BigDecimal multiply');

    // ------------------------------------------------------------------
    // 9. SAP CPI Router condition normalization (`==`/`===`/`!==` -> `=`/`!=`)
    //    SAP tenant deploy fails with:
    //    "Token '==' not supported ... Expected tokens: [=, !=, >, >=, <, <=, contains, not, in, regex]"
    // ------------------------------------------------------------------
    console.log('\n[9] SAP CPI Router condition normalization');
    const eqFlow = fromJson({
        name: 'RouterConditionEqTest',
        sender: { type: 'HTTPS', config: { address: '/eq-test' } },
        components: [
            {
                id: 'r1',
                type: 'Router',
                config: {
                    name: 'Check Operators',
                    routes: [
                        { name: 'err', condition: "${property.error} == 'true'", target: 'errStep' },
                        { name: 'strict', condition: "${header.flag} === 'YES' && ${property.note} !== 'a == b'", target: 'okStep' }
                    ],
                    defaultRoute: { name: 'def', target: 'EndEvent' }
                }
            },
            { id: 'errStep', type: 'ContentModifier', config: { name: 'Err' } },
            { id: 'okStep', type: 'ContentModifier', config: { name: 'Ok' } }
        ],
        connections: [
            { from: 'sender', to: 'r1' },
            { from: 'r1', to: 'errStep' },
            { from: 'r1', to: 'okStep' },
            { from: 'r1', to: 'EndEvent' },
            { from: 'errStep', to: 'EndEvent' },
            { from: 'okStep', to: 'EndEvent' }
        ]
    });
    const eqZip = await compileToZip(eqFlow);
    const eqIflw = (readZipEntry(eqZip, 'src/main/resources/scenarioflows/integrationflow/RouterConditionEqTest.iflw') || Buffer.from('')).toString('utf8');
    assert(eqIflw.includes("${property.error} = &apos;true&apos;"), 'Router == outside quotes normalized to single =');
    assert(eqIflw.includes("${header.flag} = &apos;YES&apos;"), 'Router === normalized to single =');
    assert(eqIflw.includes("${property.note} != &apos;a == b&apos;"), 'Router !== normalized to != while preserving == inside quoted literal');
    assert(!eqIflw.includes("${property.error} == "), 'Raw == not emitted in SAP conditionExpression');

    console.log(`\n=== ${failures === 0 ? 'ALL TESTS PASSED' : `${failures} FAILURE(S)`} ===`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
    console.error('Regression test crashed:', err);
    process.exit(1);
});
