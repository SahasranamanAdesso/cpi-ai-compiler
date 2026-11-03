import { Component } from "./Component";
import { HttpAdapter } from "./HttpAdapter";
import { IdGenerator } from "../utils/IdGenerator";

/**
 * HttpCall - Mid-flow Request Reply call to an external HTTP endpoint
 *
 * Models SAP's "Request Reply" step wired to an HTTP Receiver adapter:
 * call an external HTTP/REST/OData endpoint and continue processing with
 * its response. Same mid-flow pattern as JdbcCall/ProcessDirectCall -- a
 * BPMN <serviceTask activityType="ExternalCall"> paired with an
 * "EndpointRecevier" participant + "HTTP" messageFlow, never a
 * <callActivity> and never attached to the End event.
 *
 * SAP Evidence:
 * - CustomerMasterCAP.zip, "CustomerMasterCreateS4.iflw":
 *   ServiceTask_67 "Request Reply 1": activityType=ExternalCall,
 *   componentVersion=1.0,
 *   cmdVariantUri=ctype::FlowstepVariant/cname::ExternalCall/version::1.0.4
 *   -- identical step metadata to JdbcCall/ProcessDirectCall.
 *   MessageFlow_71 (sourceRef="ServiceTask_67" targetRef="Participant_2"
 *   "CAP"): the full HTTP Receiver 1.22.0 property block (see
 *   HttpAdapter.receiver()). The End event in that export has NO
 *   messageFlow -- the HTTP call is the flow's only outbound adapter.
 *
 * Example usage:
 * ```typescript
 * const callCap = HttpCall.call('Request Reply 1', {
 *     system: 'CAP',
 *     url: 'https://my-cap-app.cfapps.eu10.hana.ondemand.com/odata/v4/employee/Employees',
 *     method: 'POST',
 *     authentication: 'Basic',
 *     credentialName: 'CAP_Employee'
 * });
 * flow.addComponent(callCap);
 * ```
 */
export class HttpCall extends Component {

    /**
     * The HTTP receiver adapter configuration for this call. BpmnProcessMapper
     * reads this to generate the companion participant + messageFlow -- the
     * ServiceTask itself carries no adapter configuration (matches the export).
     */
    public readonly adapter: HttpAdapter;

    /**
     * @param name - Display name for the step (e.g., "Request Reply 1")
     * @param adapter - HTTP receiver adapter configuration (see HttpAdapter.receiver)
     * @param id - Optional component ID (auto-generated if not provided)
     */
    constructor(name: string, adapter: HttpAdapter, id?: string) {
        const componentId = id || IdGenerator.next("HttpCall");
        super(componentId, name, "HttpCall", {});
        this.adapter = adapter;
    }

    /**
     * Convenience factory that builds the adapter from a plain config object,
     * matching the shape ComponentFactory.createComponent uses for AI JSON.
     * The adapter's channel name defaults to "HTTP" (what SAP's editor names
     * a freshly-added HTTP receiver channel, per the evidence export), not
     * the step's display name.
     */
    static call(name: string, config: Parameters<typeof HttpAdapter.receiver>[0], id?: string): HttpCall {
        return new HttpCall(name, HttpAdapter.receiver({ ...config, name: config.name || "HTTP" }), id);
    }
}
