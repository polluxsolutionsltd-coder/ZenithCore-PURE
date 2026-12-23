/**
 * Per-request context, available anywhere during a request (Node AsyncLocalStorage). Used to carry
 * the offline flag of an item captured without a connection into the audit trail (RFP 2.18.5).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContext {
  offline?: { capturedAt: string; clientRef?: string; deviceId?: string };
  /** who, from where and through which function: written with every change to data (GS 1.5.10) */
  who?: { actor: string; ip: string; workstation: string; function: string; correlation: string };
}
export const requestContext = new AsyncLocalStorage<RequestContext>();
export const currentContext = () => requestContext.getStore();
