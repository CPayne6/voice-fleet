export type Grant = 'read' | 'followup';
export type State = 'idle' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
export type Binding = { id: string; proof: string; sessionId: string; generation: string; grant: Grant };
export type Snapshot = { sessionId: string; generation: string; state: State; canFollowUp: boolean; summary?: string };
export type FollowUp = { sessionId: string; expectedGeneration: string; message: string; idempotencyKey: string };
export type Receipt = { kind: 'accepted' | 'replayed'; sessionId: string; generation: string; idempotencyKey: string; requestId: string; response?: string };
export type AgentEvent = { id: string; kind: 'started' | 'progress' | 'completed' | 'failed' | 'blocked'; occurredAt: string };
export interface Provider {
  snapshot(sessionId: string, generation: string): Promise<Snapshot>;
  acceptIfGeneration?(request: FollowUp): Promise<Receipt>;
  events?(sessionId: string, generation: string, after?: string): Promise<{ events: AgentEvent[]; cursor: string }>;
}
export type TransportConfig = { origin: string; clientId: string; clientSecret: string };
export function transport(config: TransportConfig, fetcher?: typeof fetch): (route: string, body: object, proof?: string, signal?: AbortSignal) => Promise<any>;
export type ProgressRequest = {id:string;sessionId:string;generation:string;op:'progress'};
export type FollowUpRequest = {id:string;sessionId:string;generation:string;op:'followup';message:string;idempotencyKey:string};
export type ProgressResult = {sessionId:string;generation:string;state:State;canFollowUp:boolean;summary?:string};
export type FollowUpResult = {sessionId:string;generation:string;idempotencyKey:string;requestId:string;response?:string};
export function execute(binding: Binding, request: ProgressRequest, provider: Provider): Promise<ProgressResult>;
export function execute(binding: Binding, request: FollowUpRequest, provider: Provider): Promise<FollowUpResult>;
export function execute(binding: Binding, request: {id:string;sessionId:string;generation:string;op:'progress'|'followup';message?:string;idempotencyKey?:string}, provider: Provider): Promise<ProgressResult|FollowUpResult>;
export function main(args?: string[]): Promise<void>;
export type ProviderTurnEvent = AgentEvent['kind'];
export function projectProviderEvents(provider: 'claude' | 'codex', stdout: string): ProviderTurnEvent[];
export function runAgent(request: ReturnType<typeof transport>, binding: Binding, provider: Provider, signal?: AbortSignal): Promise<void>;
export function createClient(config: TransportConfig, fetcher?: typeof fetch): {
  enroll(details: {displayName:string;sessionId:string;generation:string}): Promise<{id:string;code:string;expiresAt:string;proof:string;sessionId:string;generation:string}>;
  claim(binding: {id:string;proof:string;sessionId:string;generation:string}): Promise<Binding>;
  request: ReturnType<typeof transport>;
  run(binding: Binding, provider: Provider, signal?: AbortSignal): Promise<void>;
};
