import { Agent } from "node:https";
import { ClientRequest } from "node:http";
import { TLSSocket } from "node:tls";
import { EventEmitter } from "node:events";
import { types } from "node:util";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import type { HttpRequest } from "@smithy/core/protocols";
import type { HttpHandlerOptions } from "@smithy/types";
const ConstructAgent = Agent,
  ConstructHandler = NodeHttpHandler,
  OriginalRequest = ClientRequest,
  OriginalSocket = TLSSocket;
const originalAddRequest = (Agent.prototype as any).addRequest;
const originalCreateConnection = Agent.prototype.createConnection;
const originalAgentDestroy = Agent.prototype.destroy;
const originalRequestDestroy = ClientRequest.prototype.destroy;
const originalSocketDestroy = TLSSocket.prototype.destroy;
const originalHandle = NodeHttpHandler.prototype.handle;
const listen = EventEmitter.prototype.on;
const addAbortListener = EventTarget.prototype.addEventListener,
  removeAbortListener = EventTarget.prototype.removeEventListener;
const nativeAborted = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)!.get!;
const failure = () => Error("OWNED_SDK_TRANSPORT_UNAVAILABLE");
declare const brand: unique symbol;
export interface OwnedSdkTransportReceipt {
  readonly [brand]: true;
}
/** Internal transport-component factory only. It cannot approve R2 or pair storage observers. */
export function createOwnedSdkHttpTransport(destination: string) {
  if (
    typeof destination !== "string" ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
  )
    throw failure();
  const endpoint = new URL(destination);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== "/" ||
    endpoint.search ||
    endpoint.hash ||
    !endpoint.hostname ||
    destination !== endpoint.origin
  )
    throw failure();
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, ""),
    port = Number(endpoint.port || 443);
  let sealed = false,
    unknown = false,
    pending = 0,
    entered = 0,
    requestsCreated = 0,
    socketsCreated = 0,
    receipt: OwnedSdkTransportReceipt | undefined;
  const requests = new Set<ClientRequest>(),
    sockets = new Set<TLSSocket>();
  const knownRequests = new WeakSet<ClientRequest>(),
    knownSockets = new WeakSet<TLSSocket>();
  const records = new Set<Promise<unknown>>();
  const controllers = new Set<AbortController>();
  let resolve!: (value: OwnedSdkTransportReceipt) => void;
  const settled = new Promise<OwnedSdkTransportReceipt>((r) => {
    resolve = r;
  });
  function check() {
    if (
      !receipt &&
      sealed &&
      !unknown &&
      !pending &&
      !entered &&
      !requests.size &&
      !sockets.size
    ) {
      receipt = Object.freeze({}) as OwnedSdkTransportReceipt;
      resolve(receipt);
    }
  }
  function destroyRequest(req: ClientRequest) {
    try {
      originalRequestDestroy.call(req);
    } catch {
      unknown = true;
    }
  }
  function destroySocket(socket: TLSSocket) {
    try {
      originalSocketDestroy.call(socket);
    } catch {
      unknown = true;
    }
  }
  function enrollSocket(socket: unknown) {
    if (!(socket instanceof OriginalSocket) || types.isProxy(socket)) {
      unknown = true;
      return;
    }
    if (knownSockets.has(socket)) return;
    knownSockets.add(socket);
    sockets.add(socket);
    socketsCreated++;
    listen.call(socket, "close", () => {
      sockets.delete(socket);
      check();
    });
    // Errors are observed, but only actual close retires the original socket.
    listen.call(socket, "error", () => {});
    if (sealed) destroySocket(socket);
  }
  function destinationMatches(options: any) {
    return (
      (options.hostname ?? options.host) === hostname &&
      Number(options.port ?? 443) === port &&
      !options.socketPath &&
      !options.auth
    );
  }
  class OwnedAgent extends ConstructAgent {
    constructor() {
      super({
        keepAlive: true,
        maxSockets: 50,
        maxCachedSessions: 0,
        proxyEnv: {},
        rejectUnauthorized: true,
      } as any);
      Object.defineProperty(this, "addRequest", {
        value: (req: ClientRequest, options: any) => {
          entered++;
          try {
            if (
              !(req instanceof OriginalRequest) ||
              types.isProxy(req) ||
              knownRequests.has(req)
            ) {
              unknown = true;
              throw failure();
            }
            knownRequests.add(req);
            requests.add(req);
            requestsCreated++;
            listen.call(req, "close", () => {
              requests.delete(req);
              check();
            });
            listen.call(req, "error", () => {});
            listen.call(req, "socket", (socket: unknown) => {
              enrollSocket(socket);
            });
            if (sealed || !destinationMatches(options)) {
              destroyRequest(req);
              return;
            }
            originalAddRequest.call(this, req, options);
          } catch (error) {
            unknown = true;
            destroyRequest(req);
            throw error;
          } finally {
            entered--;
            check();
          }
        },
      });
      Object.defineProperty(this, "createConnection", {
        value: (options: any, callback: any) => {
          entered++;
          pending++;
          try {
            if (sealed || !destinationMatches(options)) {
              callback(failure());
              return undefined;
            }
            const socket = originalCreateConnection.call(
              this,
              options,
              callback,
            );
            enrollSocket(socket);
            return socket;
          } catch (error) {
            unknown = true;
            throw error;
          } finally {
            pending--;
            entered--;
            check();
          }
        },
      });
    }
  }
  const agent = new OwnedAgent();
  const stock = new ConstructHandler({ httpsAgent: agent });
  function data(value: object, key: string) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d && "value" in d) return d.value;
    if (d) throw failure();
    return undefined;
  }
  function captureQuery(query: unknown) {
    if (query === undefined) return undefined;
    if (
      !query ||
      typeof query !== "object" ||
      types.isProxy(query) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(query))
    )
      throw failure();
    const captured: Record<string, string | readonly string[] | null> =
      Object.create(null);
    for (const key of Reflect.ownKeys(query)) {
      const descriptor = Object.getOwnPropertyDescriptor(query, key)!;
      if (typeof key !== "string" || !("value" in descriptor)) throw failure();
      const value = descriptor.value;
      if (value === null || typeof value === "string") {
        captured[key] = value;
        continue;
      }
      if (
        !Array.isArray(value) ||
        types.isProxy(value) ||
        Object.getPrototypeOf(value) !== Array.prototype
      )
        throw failure();
      const length = Object.getOwnPropertyDescriptor(value, "length")!.value;
      if (Reflect.ownKeys(value).length !== length + 1) throw failure();
      const values: string[] = [];
      for (let index = 0; index < length; index++) {
        const item = Object.getOwnPropertyDescriptor(value, String(index));
        if (!item || !("value" in item) || typeof item.value !== "string")
          throw failure();
        values.push(item.value);
      }
      captured[key] = Object.freeze(values);
    }
    return Object.freeze(captured);
  }
  function validate(request: HttpRequest) {
    if (!request || typeof request !== "object" || types.isProxy(request))
      throw failure();
    const method = data(request, "method"),
      path = data(request, "path"),
      fragment = data(request, "fragment");
    if (
      typeof method !== "string" ||
      typeof path !== "string" ||
      (fragment !== undefined && typeof fragment !== "string")
    )
      throw failure();
    const requestPort = data(request, "port");
    if (
      requestPort !== undefined &&
      (typeof requestPort !== "number" || !Number.isInteger(requestPort))
    )
      throw failure();
    if (
      data(request, "protocol") !== "https:" ||
      data(request, "hostname") !== hostname ||
      (requestPort ?? 443) !== port ||
      data(request, "username") ||
      data(request, "password")
    )
      throw failure();
    const copy = Object.create(null);
    for (const key of Reflect.ownKeys(request)) {
      const descriptor = Object.getOwnPropertyDescriptor(request, key)!;
      if (typeof key !== "string" || !("value" in descriptor)) throw failure();
      copy[key] = descriptor.value;
    }
    const headers = data(request, "headers");
    if (headers !== undefined) {
      if (
        !headers ||
        typeof headers !== "object" ||
        types.isProxy(headers) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(headers))
      )
        throw failure();
      const captured = Object.create(null);
      for (const key of Reflect.ownKeys(headers)) {
        const descriptor = Object.getOwnPropertyDescriptor(headers, key)!;
        if (
          typeof key !== "string" ||
          !("value" in descriptor) ||
          typeof descriptor.value !== "string"
        )
          throw failure();
        if (key.toLowerCase() === "host" && descriptor.value !== endpoint.host)
          throw failure();
        captured[key] = descriptor.value;
      }
      copy.headers = Object.freeze(captured);
    }
    copy.query = captureQuery(data(request, "query"));
    return Object.freeze(copy) as HttpRequest;
  }
  function seal() {
    sealed = true;
    for (const controller of controllers) controller.abort();
    for (const req of requests) destroyRequest(req);
    for (const socket of sockets) destroySocket(socket);
    try {
      originalAgentDestroy.call(agent);
    } catch {
      unknown = true;
    }
    check();
  }
  const handler = Object.freeze({
    metadata: Object.freeze({ handlerProtocol: "http/1.1" }),
    handle: (request: HttpRequest, options?: HttpHandlerOptions) => {
      let capturedRequest: HttpRequest;
      try {
        if (sealed) throw failure();
        capturedRequest = validate(request);
      } catch (error) {
        return Promise.reject(error);
      }
      const controller = new AbortController();
      let source: AbortSignal | undefined, requestTimeout: number | undefined;
      try {
        if (options !== undefined) {
          if (
            !options ||
            typeof options !== "object" ||
            types.isProxy(options) ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(options))
          )
            throw failure();
          const captured: Record<string, unknown> = Object.create(null);
          for (const key of Reflect.ownKeys(options)) {
            if (key !== "abortSignal" && key !== "requestTimeout")
              throw failure();
            const descriptor = Object.getOwnPropertyDescriptor(options, key);
            if (!descriptor?.enumerable || !("value" in descriptor))
              throw failure();
            captured[key] = descriptor.value;
          }
          source = captured.abortSignal as AbortSignal | undefined;
          if (
            source !== undefined &&
            (types.isProxy(source) || !(source instanceof AbortSignal))
          )
            throw failure();
          if (source) nativeAborted.call(source);
          requestTimeout = captured.requestTimeout as number | undefined;
          if (
            requestTimeout !== undefined &&
            (typeof requestTimeout !== "number" ||
              !Number.isFinite(requestTimeout) ||
              requestTimeout < 0)
          )
            throw failure();
        }
      } catch (error) {
        return Promise.reject(error);
      }
      const cancel = () => controller.abort();
      const cleanup = () => {
        controllers.delete(controller);
        if (source) removeAbortListener.call(source, "abort", cancel);
      };
      pending++;
      entered++;
      controllers.add(controller);
      if (source) {
        addAbortListener.call(source, "abort", cancel, { once: true });
        if (nativeAborted.call(source)) cancel();
      }
      let actual: ReturnType<typeof originalHandle>;
      try {
        actual = originalHandle.call(stock, capturedRequest, {
          ...(requestTimeout === undefined ? {} : { requestTimeout }),
          abortSignal: controller.signal,
        });
      } catch (error) {
        actual = Promise.reject(error);
      }
      records.add(actual);
      void actual.then(
        () => {
          cleanup();
          pending--;
          records.delete(actual);
          check();
        },
        () => {
          cleanup();
          pending--;
          records.delete(actual);
          check();
        },
      );
      entered--;
      check();
      return actual;
    },
    destroy: seal,
    // SDK logging/config discovery cannot expose or replace the owned Agent.
    updateHttpClientConfig: (key: unknown, _value: unknown) => {
      if (key !== Symbol.for("logger")) throw failure();
    },
    httpHandlerConfigs: () => Object.freeze({}),
  });
  const observation = Object.freeze({
    sealAndAbort: seal,
    snapshot: () =>
      Object.freeze({
        state: unknown
          ? "UNKNOWN"
          : receipt
            ? "CLOSED"
            : sealed
              ? "SEALED"
              : "OPEN",
        pendingOriginalTasks: pending,
        requestsCreated,
        socketsCreated,
        liveRequests: requests.size,
        liveSockets: sockets.size,
      }),
    observeOriginalSettlement: () => settled,
    inspectReceipt: (value: OwnedSdkTransportReceipt) => {
      if (value !== receipt || !receipt || unknown) throw failure();
      return "KNOWN_SDK_TRANSPORT_TASKS_CLOSED" as const;
    },
  });
  return Object.freeze({ handler, observation });
}
