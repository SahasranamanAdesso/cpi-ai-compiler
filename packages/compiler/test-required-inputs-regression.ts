/**
 * Regression test - environment inputs selected after generation
 * (Option A: user-selected security material / endpoints written into the ZIP)
 *
 * Covers:
 *   1. getRequiredInputs() lists missing credential/URL fields with the
 *      right kind per auth type (Basic -> UserCredential, OAuth2 ->
 *      OAuth2ClientCredential, None -> no credential).
 *   2. withDraftPlaceholders() lets an incomplete AI draft pass the normal
 *      fromJson() -> validate() pipeline.
 *   3. applyInputs() writes the user's answers; the compiled .iflw carries
 *      exactly those values (no draft stand-ins leak into the ZIP).
 *   4. Unknown input keys and non-URL endpoint values are rejected.
 *   5. Values the AI already filled are not re-requested (onlyMissing).
 */

import { fromJson, validate, compileToZip, getRequiredInputs, applyInputs, withDraftPlaceholders, getCapabilities, IFlowJson } from './src/index';
import { readZipEntry } from './scripts/inspectZip';

let failures = 0;

function assert(condition: boolean, message: string): void {
    if (condition) {
        console.log(`  PASS: ${message}`);
    } else {
        console.error(`  FAIL: ${message}`);
        failures++;
    }
}

/** The CustomerMaster scenario as the AI should now draft it: no URL, no credential. */
function draft(): IFlowJson {
    return {
        name: 'CustomerMasterCreateS4',
        sender: { type: 'HTTPS', config: { name: 'HTTPS', system: 'Postman', address: '/postmantocap' } },
        components: [
            { id: 'setContentType', type: 'ContentModifier', config: { name: 'Content Modifier 1', headers: [{ name: 'Content-Type', value: 'application/json' }] } },
            { id: 'callCap', type: 'HttpCall', config: { name: 'Request Reply 1', system: 'CAP', url: '', method: 'POST', authentication: 'Basic', credentialName: '' } }
        ],
        connections: [
            { from: 'sender', to: 'setContentType' },
            { from: 'setContentType', to: 'callCap' }
        ]
    };
}

async function main(): Promise<void> {
    console.log('[1] Capabilities tell the AI not to invent environment values');
    assert(/NEVER invent/.test(getCapabilities().environmentInputs), 'capabilities.environmentInputs rule present');

    console.log('\n[2] getRequiredInputs() on the draft');
    const inputs = getRequiredInputs(draft());
    const byKey = new Map(inputs.map(i => [i.key, i]));
    assert(inputs.length === 2, `two missing inputs (got ${JSON.stringify(inputs.map(i => i.key))})`);
    assert(byKey.get('callCap.url')?.kind === 'Url', 'callCap.url is a Url input');
    assert(byKey.get('callCap.credentialName')?.kind === 'UserCredential', 'Basic auth -> UserCredential dropdown');
    assert(/CAP/.test(byKey.get('callCap.credentialName')?.label || ''), 'label names the target system');

    const oauthDraft = draft();
    oauthDraft.components![1].config.authentication = 'OAuth2';
    assert(getRequiredInputs(oauthDraft).find(i => i.field === 'credentialName')?.kind === 'OAuth2ClientCredential', 'OAuth2 auth -> OAuth2ClientCredential dropdown');

    const noAuthDraft = draft();
    noAuthDraft.components![1].config.authentication = 'None';
    assert(!getRequiredInputs(noAuthDraft).some(i => i.field === 'credentialName'), 'no auth -> no credential requested');

    const receiverDraft: IFlowJson = { name: 'R', sender: { type: 'HTTPS', config: { address: '/x' } }, receiver: { type: 'HTTP', config: { system: 'S4', authentication: 'Basic' } }, components: [] };
    assert(getRequiredInputs(receiverDraft).map(i => i.key).sort().join(',') === 'receiver.credentialName,receiver.url', 'flow-level receiver inputs detected');

    console.log('\n[3] Draft passes validation with stand-ins');
    const draftFlow = fromJson(withDraftPlaceholders(draft()));
    const draftValidation = validate(draftFlow);
    assert(draftValidation.valid, `draft validates (errors: ${JSON.stringify(draftValidation.errors)})`);
    let threw = false;
    try { fromJson(draft()); } catch { threw = true; }
    assert(threw, 'raw draft (empty url) is still rejected by fromJson -- a ZIP cannot be built without real values');

    console.log('\n[4] applyInputs() -> ZIP carries the user\'s values');
    const url = 'https://930ef358trial-dev-db-app-srv.cfapps.us10-001.hana.ondemand.com/odata/v4/employee/Employees';
    const completed = applyInputs(draft(), { 'callCap.url': url, 'callCap.credentialName': 'CAP_Employee' });
    assert(getRequiredInputs(completed).length === 0, 'no inputs missing after applyInputs');
    assert(draft().components![1].config.url === '', 'applyInputs does not mutate its input');
    const flow = fromJson(completed);
    assert(validate(flow).valid, 'completed flow validates');
    const iflw = readZipEntry(await compileToZip(flow), 'src/main/resources/scenarioflows/integrationflow/CustomerMasterCreateS4.iflw').toString('utf-8');
    assert(iflw.includes(`<value>${url}</value>`), 'endpoint URL written to httpAddressWithoutQuery');
    assert(/<key>credentialName<\/key>\s*<value>CAP_Employee<\/value>/.test(iflw), 'credential name written');
    assert(!/DRAFT_|draft\.invalid/.test(iflw), 'no draft stand-ins in the ZIP');

    console.log('\n[5] Rejections');
    threw = false;
    try { applyInputs(draft(), { 'callCap.method': 'GET' }); } catch { threw = true; }
    assert(threw, 'non-input key (callCap.method) rejected');
    threw = false;
    try { applyInputs(draft(), { 'callCap.url': 'not a url' }); } catch { threw = true; }
    assert(threw, 'non-URL endpoint rejected');

    console.log('\n[6] Values stated in the prompt are not re-requested');
    const partly = draft();
    partly.components![1].config.url = url;
    const remaining = getRequiredInputs(partly).map(i => i.key);
    assert(remaining.length === 1 && remaining[0] === 'callCap.credentialName', 'only the credential is still requested');
    assert(getRequiredInputs(partly, { onlyMissing: false }).find(i => i.key === 'callCap.url')?.currentValue === url, 'onlyMissing:false exposes the AI-filled value for override');

    console.log(`\n${failures === 0 ? 'ALL TESTS PASSED' : `${failures} FAILURE(S)`}`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
