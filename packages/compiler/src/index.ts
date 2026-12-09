/**
 * CPI AI Compiler - Core Compiler Package
 *
 * AI-powered npm package for compiling SAP Cloud Integration (CPI) Integration Flows.
 *
 * ## Quick Start
 *
 * ```typescript
 * import { compileToZip, IFlow, HttpAdapter } from '@cpi-ai/compiler';
 *
 * const flow = new IFlow("MyFlow");
 * flow.setSender(HttpAdapter.sender({ address: "/api/orders" }));
 * flow.setReceiver(HttpAdapter.receiver({ url: "https://example.com" }));
 *
 * const zipBuffer = await compileToZip(flow);
 * fs.writeFileSync("MyFlow.zip", zipBuffer);
 * ```
 *
 * @packageDocumentation
 */

// ============================================================================
// PRIMARY PUBLIC API - Compiler Functions (4 core functions)
// ============================================================================

/**
 * Primary compiler functions - use these for most use cases
 */
export { compile, compileToZip, compileToZipWithReport } from './api/compile';
export type { CompileOptions, CompileToZipResult } from './api/compile';
export { validate } from './api/validate';
export { supportedComponents } from './api/components';
export { getCapabilities } from './api/capabilities';

// Export validation types
export type { ValidationResult, ValidationError, ValidationSeverity } from './api/validate';

// Export capabilities types
export type { Capabilities, ComponentCapability, AdapterCapability } from './api/capabilities';

// ============================================================================
// EXTENDED API - Model Layer (for building flows)
// ============================================================================

/**
 * Core model classes for building Integration Flows
 */
export { IFlow } from './model/IFlow';
export { Component } from './model/Component';
export { Connection } from './model/Connection';
export { Resource } from './model/Resource';
export { Router, Route, normalizeSapConditionExpression } from './model/Router';
export { GroovyScript } from './model/GroovyScript';
export { GroovyResource } from './model/GroovyResource';
export type { GroovyResourceOptions } from './model/GroovyResource';
export {
    generateGroovyScript,
    augmentGroovyScriptWithMpl,
    buildMplLoggingSnippet,
    normalizeMplCustomHeaders,
    normalizeGroovyAssignments,
    validateGroovyGenerationOptions
} from './model/GroovyScriptGenerator';
export type {
    GroovyValueSource,
    MplCustomHeaderConfig,
    MplCustomHeaderInput,
    GroovyAssignmentConfig,
    GroovyAssignmentInput,
    GroovyInputValidationConfig,
    GroovyOperandRef,
    GroovyResponseMapLookup,
    GroovyCalculationConfig,
    GroovyResponseOutputField,
    GroovyResponseProcessingConfig,
    GroovyScriptGenerationOptions
} from './model/GroovyScriptGenerator';
export { DataStore } from './model/DataStore';
export { Multicast } from './model/Multicast';
export { Splitter } from './model/Splitter';
export { Gather } from './model/Gather';
export { MessageMapping } from './model/MessageMapping';
export { MappingResource } from './model/MappingResource';
export type { MappingSchemaRef, MappingFieldRule } from './model/MappingResource';
export { XsdResource } from './model/XsdResource';
export { XmlValidator } from './model/XmlValidator';
export { XsltMapping } from './model/XsltMapping';
export { XsltResource } from './model/XsltResource';
export { ProcessCall } from './model/ProcessCall';
export { JdbcCall } from './model/JdbcCall';
export { ProcessDirectCall } from './model/ProcessDirectCall';
export { HttpCall } from './model/HttpCall';
export { LocalIntegrationProcess } from './model/LocalIntegrationProcess';
export { ExceptionSubprocess } from './model/ExceptionSubprocess';
export { HttpAdapter } from './model/HttpAdapter';
export { ODataAdapter } from './model/ODataAdapter';
export { SftpAdapter } from './model/SftpAdapter';
export { SoapAdapter } from './model/SoapAdapter';
export { IdocAdapter } from './model/IdocAdapter';
export { JdbcAdapter } from './model/JdbcAdapter';
export { ProcessDirectAdapter } from './model/ProcessDirectAdapter';
export { RfcAdapter } from './model/RfcAdapter';
export { JmsAdapter } from './model/JmsAdapter';
export { AmqpAdapter } from './model/AmqpAdapter';

// ============================================================================
// PUBLIC API - Mapper Layer
// ============================================================================

/**
 * Mapper that transforms IFlow model to BPMN IR
 */
export { BpmnProcessMapper } from './mapper/BpmnProcessMapper';
export { ComponentMapper } from './mapper/ComponentMapper';

// ============================================================================
// PUBLIC API - IR Layer
// ============================================================================

/**
 * BPMN Intermediate Representation classes
 */
export { BpmnDefinitions } from './ir/BpmnDefinitions';
export { BpmnCollaboration } from './ir/BpmnCollaboration';
export { BpmnProcess } from './ir/BpmnProcess';
export { BpmnNode } from './ir/BpmnNode';
export { BpmnParticipant } from './ir/BpmnParticipant';
export { BpmnMessageFlow } from './ir/BpmnMessageFlow';
export { BpmnSequenceFlow } from './ir/BpmnSequenceFlow';
export { BpmnSubProcess } from './ir/BpmnSubProcess';
export { BpmnDiagram } from './ir/BpmnDiagram';
export { BpmnShape } from './ir/BpmnShape';
export { BpmnEdge } from './ir/BpmnEdge';
export { IflProperty } from './ir/IflProperty';

// ============================================================================
// PUBLIC API - Serialization Layer
// ============================================================================

/**
 * Serializers and packagers for generating .iflw artifacts
 */
export { IflowSerializer } from './serializer/IflowSerializer';
export { IflowPackager } from './packager/IflowPackager';

// ============================================================================
// PUBLIC API - iFlow Auto-Arrange (layout)
// ============================================================================

/**
 * Automatic iFlow arrangement. Runs by default at the end of compile/compileToZip;
 * the functions below expose it for .iflw / .zip files produced elsewhere.
 * Engine ported from https://github.com/david10ten/cpi-ai-viewer (pure Node, no UI).
 */
export { arrangeIflwXml, arrangeIflowZip } from './layout/iflow-arranger';
export type { ArrangeIflwResult, ArrangeZipResult, IflwLayoutReport, LayoutOptions } from './layout/iflow-arranger';
export { DEFAULT_LAYOUT_SETTINGS, normalizeSettings } from './layout/iflow-arranger-engine';
export type { LayoutSettings, LayoutPlanReport } from './layout/iflow-arranger-engine';

// ============================================================================
// PUBLIC API - Registry Layer
// ============================================================================

/**
 * Component registry for SAP CPI component metadata
 */
export { Registry } from './registry/Registry';
export { ComponentRegistry } from './registry/ComponentRegistry';

// ============================================================================
// PUBLIC API - Factory Layer (new in Step 11)
// ============================================================================

/**
 * Generic factory functions for creating components from AI JSON
 */
export { createComponent, createAdapter, fromJson } from './factory/ComponentFactory';
export { getRequiredInputs, applyInputs, withDraftPlaceholders } from './factory/RequiredInputs';
export type { RequiredInput, RequiredInputKind } from './factory/RequiredInputs';
export type {
    ComponentType,
    AdapterType,
    AdapterDirection,
    ComponentConfig,
    AdapterConfig,
    ResourceConfig,
    ConnectionConfig,
    IFlowJson
} from './factory/ComponentFactory';
