/**
 * FormPilot's universal answering engine.
 *
 * Platform-independent: consumes NormalizedQuestion[] plus an AnswerContext
 * and produces NormalizedAnswer[]. Nothing in this module touches the DOM.
 */
export * from './matching';
export * from './answer-key-parser';
export * from './confidence-engine';
export * from './non-ai-engine';
export * from './ai-engine';
export * from './hybrid-engine';
export * from './answer-orchestrator';
