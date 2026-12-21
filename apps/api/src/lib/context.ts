/**
 * Per-request context, available anywhere during a request (Node AsyncLocalStorage). Used to carry
 * the offline flag of an item captured without a connection into the audit trail (RFP 2.18.5).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContext { offline?: { capturedAt: string; clientRef?: string; deviceId?: string } }
export const requestContext = new AsyncLocalStorage<RequestContext>();
export const currentContext = () => requestContext.getStore();
