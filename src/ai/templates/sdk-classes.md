# Supported SDK Classes (Version 1.0)

## IFlow - Main Integration Flow container

**Constructor:** `new IFlow(name: string)`

**Methods:**
- `addComponent(component: Component): IFlow`
- `connect(from: Component, to: Component): IFlow`
- `getComponents(): Component[]`
- `getConnections(): Connection[]`

**Example:**
```
const flow = new IFlow("MyFlow");
```

## Component - Generic CPI component

**Constructor:** `new Component(id: string, name: string, componentType: string)`

**Properties:**
- `id: string` - Unique identifier (e.g., "CallActivity_1")
- `name: string` - Display name (e.g., "Set Body")
- `componentType: string` - Technical type (see supported types below)
- `properties: Record<string, any>` - Component-specific properties

**Example:**
```
const component = new Component("CallActivity_1", "Set Body", "Enricher");
component.properties.bodyType = "constant";
component.properties.body = "Hello World";
```

## GroovyScript, MPL Custom Headers & Error Routing

- **GroovyScript**: `new GroovyScript(name, scriptName, additionalProperties?, id?, scriptConfig?, scriptContent?)` or `GroovyScript.withMplHeaders(...)`, `GroovyScript.inputValidator(...)`, `GroovyScript.responseProcessor(...)`.
  - Records SAP CPI MPL custom headers via null-safe `def messageLog = messageLogFactory.getMessageLog(message); if (messageLog != null) { messageLog.addCustomHeaderProperty(name, value) }`.
  - Sets Camel headers (`message.setHeader`) and exchange properties (`message.setProperty`) independently.
  - Multiple `GroovyScript` steps in one flow are supported; each references a `.groovy` file in `src/main/resources/script/`.
- **Router**: `new Router(name)` with `.when(condition, routeName?).to(target)` and `.otherwise(defaultName?).to(target)`. Targets may be component IDs, `"EndEvent"`, or `"receiver"`.
- **HttpCall**: `HttpCall.call(name, { url, method?, authentication?, credentialName?, throwExceptionOnFailure? })`.
- **ContentModifier**: `createComponent('ContentModifier', { name, bodyType: 'expression' | 'constant', headers: [{ name, value }], properties?: [...], wrapContent? })`.

## Automatically Added by Compiler

The compiler automatically adds these when not explicitly overridden:
- HTTPS Sender (or configured sender)
- HTTP Receiver (omitted automatically when using mid-flow `HttpCall`/`JdbcCall`/`ProcessDirectCall` with no flow-level receiver)
- Start Event and End Event (supports multiple terminal branches into End Event)
