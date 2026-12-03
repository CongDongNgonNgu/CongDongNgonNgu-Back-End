# Diagnostic SDK HTTP transport closure: proposed contract

SPEC ONLY; base3f3a614. No implementation, network, provider or runtime-drain acceptance. Ordinary R2 construction remains unchanged. API/interface-design and git-workflow skills applied.

## Installed source evidence

@smithy/node-http-handler/dist-cjs/index.js: constructor resolves configProvider through Promise; handle awaits it. destroy at265 only destroys this.config agents: before first handle this.config is undefined. A handle suspended at config await can resume after destroy. handle resolves on response/body-write promises, not original request/socket closure. Expect100-continue allocates an ad hoc Agent unless externalAgent; resolveDefaultConfig439 sets that flag for a genuine supplied HTTPS Agent instance.

Local Node v24.18 embedded _http_agent:356 addRequest owns queued/reused requests;427 createSocket invokes createConnection;660 destroy iterates active/free sockets, does not establish queued-request close. https:326 createConnection calls tls.connect367, returns socket431; session cache defaults100 at463. Exact Linux runtime must be crosschecked before acceptance.

An exact stock-created socket cannot be enrolled before OS dispatch because original createConnection returns it afterward. Enroll creation CALL before invoking captured original; attach original returned TLSSocket close/error synchronously before first await/return to Agent. Root accepts this precise boundary. Throw/unsupported/no returned identity remains UNKNOWN. A socket field boolean never substitutes for actual close; synchronous pre-observer close needs captured-intrinsic source proof or stays pending.

## Closed construction and API

Proposed sole entry createDiagnosticR2AttachmentStorage(existing approved configuration) constructs genuine storage, S3Client, stock NodeHttpHandler and internally defined HTTPS Agent subclass. Returns frozen {storage, transportObservation}. No caller transport/Agent/client/factory/callback/DNS/TLS options, promise list or quiet predicate. Existing exact endpoint/account/bucket/credential approval precedes dispatch; all secrets private, never snapshots/errors. Approval is not invented by this factory.

Closed private WeakMaps bind genuine storage, transport owner and exact observer150; claim original operation observer before exposing storage. No public registration writer. Copied/prototype/transport-injected instances cannot acquire association. Ordinary constructor remains unchanged. Handler/client/config-update/raw Agent APIs stay private; only existing storage operations send.

transportObservation: sealAndAbort(), snapshot(), observeOriginalSettlement(), inspectReceipt(receipt). Seal irreversible/idempotent. Exact same-owner opaque receipt states KNOWN_SDK_TRANSPORT_TASKS_CLOSED only. Privately composed final receipt additionally joins associated operation150 receipt. Neither is global QUIET, SQL outcome, TLS memory-erasure, remote deletion or publication authority. Empty counters while OPEN grant nothing.

Use fixed synchronous stock handler options and genuine internally owned HTTPS Agent, guaranteeing externalAgent for Expect100. Invoke captured original handler method with pre-enrolled task. Recheck sealed at handler entry AND private addRequest, covering configProvider await race. Denied late-created ClientRequest must be explicitly destroyed and observed through actual close, not called never-created. Do not throw an unobserved request error.

Diagnostic policy: approved HTTPS origin443, normal DNS/certificate/hostname/SNI checks; no HTTP, redirect, fallback, socketPath, custom lookup/createConnection/truststore/rejectUnauthorized exception. Existing S3 forcePathStyle/auto/maxAttempts1 preserved. Internally fixed empty proxyEnv must be source-proven to prevent Node24 implicit environment proxy; no caller proxy fields. Verify runtime version exactly, fail closed on unsupported semantics. maxCachedSessions0 is a deliberate prospective diagnostic-only deviation from stock100: removes that session-cache retention; measure cost later, no headroom claim. It does not prove all TLS buffers erased.

## Original ownership and final join

Private Agent subclass captures original addRequest/createConnection/destroy and EventEmitter methods. addRequest records exact ClientRequest/listeners before original dispatch, including queued and reuse paths. createConnection records creation operation before original call, then attaches exact returned TLSSocket observers synchronously. Reused sockets must already be owned exact objects. Late creation after seal destroys and retains actual socket until actual close. Ambiguous identities/destroy failures retain UNKNOWN.

Enroll original handle task before stock invocation and keep actual promise independent of foreground abort. Associated observer150 continues to own sends/results/bodies/pipelines. Requests require actual ClientRequest close; sockets independently require original TLSSocket close; creation calls and handler original continuations must settle. Request close is not full HTTP completion or TLS socket quiet. Response bodies remain required through operation150.

Agent.destroy return, request finish/error/aborted, socket end/secureConnect/destroyed, handle rejection and empty Agent dictionaries are insufficient. Explicitly destroy queued requests too; Agent.destroy covers only its active/free socket sets. Preserve free/reused sockets, late DNS/TLS errors, late response/body enrollment and outstanding callbacks. Unknown/missing close remains retained, never cleared by timer or caller promises. Register scopes before synchronous reentrant seal; no receipt during call-registration gaps. Preserve original error plus independent cleanup debt.

Composite receipt factors requests + creation operations + exact sockets + stock handler tasks + SDK operation150, using only private genuine association. Both observers seal before join; no caller receipt list. FINAL SDK resource phase follows original provider cleanup, since cleanup may still need fresh I/O before seal. Other owners/app/SQL/Nest response lifetimes remain separate.

## Verification plan and unresolved proof

- Model RED: configProvider pause/seal/resume; reentrant seal; Expect100 real Agent/externalAgent; no ad hoc escape; copied/foreign receipt; constructor getters/proxies never execute; closed endpoint/proxy policy; original ordinary flow preserved.
- maxSockets1 queued request seal; request-close/socket-close in both orders; free/reused socket; creation callback after seal; handle rejection before socket close; lost close/unsupported creation UNKNOWN. No counter-only proof.
- Genuine Linux loopback TLS component suite: real ClientRequest/TLSSocket with keepalive, saturation, Expect100, delayed headers/body/close and handshake/abort/late errors. Fixed test CA exists only in separate test fixture construction, no production truststore exception. Server/listener/accepted-socket cleanup separately observed. This is not private R2/TEST approval.
- Genuine SDK/storage operation150 composition: slow body/send/close ordering, late rejection body, exact private observer pairing, no fake SDK or supplied promise closure grant.
- Exact Linux Node/Smithy source, type/build, existing R2 observer/read/PUT/ordinary tests required. No local socket/provider tests run. Root reviews contract before code.

Remaining decisions: exact existing approval authority captured by new factory; Linux proxyEnv semantics and unsupported-runtime rejection; bounded production observer enrollment under synchronous socket failure. No source or full Nest drain acceptance claimed.
