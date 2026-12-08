# Example Patterns

## Example 1: Simple message modification

```
const flow = new IFlow("MessageModifier");
const modifier = new Component("CallActivity_1", "Set Body", "Enricher");
modifier.properties.bodyType = "constant";
modifier.properties.body = "Modified message content";
flow.addComponent(modifier);
export default flow;
```

## Example 2: Multiple processing steps

```
const flow = new IFlow("MultiStep");

const step1 = new Component("CallActivity_1", "Add Timestamp", "Enricher");
step1.properties.bodyType = "constant";
step1.properties.body = "Step 1 completed";

const step2 = new Component("CallActivity_2", "Add Metadata", "Enricher");
step2.properties.bodyType = "constant";
step2.properties.body = "Step 2 completed";

flow.addComponent(step1);
flow.addComponent(step2);
flow.connect(step1, step2);

export default flow;
```

## Example 3: Input Validation + MPL Custom Headers + Downstream Response + Error Routing

```
const flow = fromJson({
  name: "ValidatedApiFlow",
  sender: { type: "HTTPS", config: { address: "/api/process" } },
  components: [
    {
      id: "validateInput",
      type: "GroovyScript",
      config: {
        name: "Validate Query and Log MPL",
        scriptName: "script1.groovy",
        inputValidation: {
          requiredParams: ["itemId", "quantity"],
          logToMpl: true
        }
      }
    },
    {
      id: "inputRouter",
      type: "Router",
      config: {
        name: "Check input",
        routes: [{ name: "success", condition: "${property.error} = 'false'", target: "callApi" }],
        defaultRoute: { name: "error", target: "inputErrorMsg" }
      }
    },
    {
      id: "inputErrorMsg",
      type: "ContentModifier",
      config: {
        name: "Input error message",
        bodyType: "expression",
        headers: [
          { name: "CamelHttpResponseText", value: "Unprocessable Content" },
          { name: "CamelHttpResponseCode", value: "422" },
          { name: "Content-Type", value: "application/json" }
        ],
        wrapContent: '{ "success": false, "message": "${property.errorMessage}" }'
      }
    },
    {
      id: "callApi",
      type: "HttpCall",
      config: {
        name: "Call Downstream",
        url: "https://api.example.com/items/${property.itemId}",
        method: "GET",
        throwExceptionOnFailure: false
      }
    },
    {
      id: "processResp",
      type: "GroovyScript",
      config: {
        name: "Read results",
        scriptName: "script2.groovy",
        responseProcessing: {
          statusCheck: { field: "result", successValue: "success", errorValue: "error", errorDetailField: "error-type" },
          requiredProperties: ["itemId", "quantity"],
          logToMpl: true
        }
      }
    },
    {
      id: "responseRouter",
      type: "Router",
      config: {
        name: "Check response",
        routes: [{ name: "success", condition: "${property.error} = 'false'", target: "EndEvent" }],
        defaultRoute: { name: "error", target: "httpErrorMsg" }
      }
    },
    {
      id: "httpErrorMsg",
      type: "ContentModifier",
      config: {
        name: "HTTP call error message",
        bodyType: "expression",
        headers: [
          { name: "CamelHttpResponseText", value: "Bad Request" },
          { name: "CamelHttpResponseCode", value: "400" }
        ],
        wrapContent: '{ "success": false, "message": "${property.errorMessage}" }'
      }
    }
  ],
  connections: [
    { from: "sender", to: "validateInput" },
    { from: "validateInput", to: "inputRouter" },
    { from: "inputRouter", to: "callApi" },
    { from: "inputRouter", to: "inputErrorMsg" },
    { from: "inputErrorMsg", to: "EndEvent" },
    { from: "callApi", to: "processResp" },
    { from: "processResp", to: "responseRouter" },
    { from: "responseRouter", to: "EndEvent" },
    { from: "responseRouter", to: "httpErrorMsg" },
    { from: "httpErrorMsg", to: "EndEvent" }
  ]
});
```

## Important Rules

- Always export default flow
- Component IDs must be unique
- Use "CallActivity_X" naming convention for component IDs
- componentType must be one of the supported types
