# Original R2 operation lifetime observer

Source-only increment; no live R2, database, launch, deployment or full diagnostic
runtime acceptance. Ordinary construction does not enable the observer.

## Closed contract

`R2AttachmentStorage.observeOriginalOperations()` must be called on the genuine
instance before its first asynchronous storage operation. Repeated claims return
the same original observer. Late claims, copied instances and prototype-only
instances cannot create an original observation. There is no exported registry
factory, caller promise list, manual debt-clear method or caller quiet flag.

The observer exposes terminal `sealAndAbort()`, an immutable diagnostic snapshot,
one `observeOriginalSettlement()` promise and identity-checked `inspectReceipt()`.
Only the same original private receipt returns `KNOWN_OPERATION_TASKS_SETTLED`.
This is component-local evidence of visible known tasks and bodies, never an
admission/publication/cleanup grant or global runtime QUIET. Zero counters while
OPEN do not imply closure. UNKNOWN is irreversible and settlement stays pending.

Original returned operation promises are enrolled before their first await,
including processing/read-transfer admission and multi-command cleanup methods.
The exact SDK send, result continuation, transfer/controller retirement callbacks,
provider Readable close, PUT source/guard and pipeline completion, and returned
read guard/pipeline completion remain retained independently of foreground abort.
EOF, error, destroy requested, SDK rejection and an empty active-controller set
are insufficient to establish body/task closure. Late recognized bodies are
aborted and retained through original close; a present unsupported body remains
UNKNOWN. Request-body closure is observed separately, never inferred from send
settlement or used to certify a file/native producer outside this adapter.

Bounded own-DATA inspection covers success `Body` and rejection `$response.body`
(including the SDK's non-enumerable response slot). Inherited/accessor/proxy body
shapes are rejected without invoking their callbacks. JavaScript's own promise
assimilation precedes delivery to the observer and is not an observer operation.
Installed Smithy schema/serde middleware attaches the original `$response` on
failed deserialization; this source evidence motivated the rejection-body test.

## Retirement ordering

Application forward/admission seal is a separate future composition operation.
Existing genuinely admitted prelisted cleanup/recovery completes using its
existing SQL/ownership proofs while this component remains OPEN. Only afterward
may the owner terminally seal storage dispatch, abort/join its original tasks,
and request client destruction. Every continuation checks the terminal seal
before a later SDK dispatch. There is no caller-selected cleanup purpose or
post-seal recovery bypass. Incomplete or lost cleanup remains separate debt.

`close()` / SDK client `destroy()` request shutdown synchronously; they do not
prove actual operation or socket closure. A thrown destroy records UNKNOWN and
invalidates receipt inspection. Even a successful component receipt does NOT
prove hidden SDK HTTP-agent/socket closure, absence of remote objects after a
rejected PUT, or whole HTTP/pool/native bundle drain. Actual Nest QUIET still
needs original transport ownership/closure evidence, otherwise honest DEBT.
A stock NodeHttpHandler with independently owned agent/socket observation is a
possible later assessment, not implemented or authorized by this increment.

## Verification

Initial RED: four runtime cases failed at the missing observer API (5.999 s).
GREEN: late send/body and rejection-body closure, unsupported late bodies,
getter/proxy callback count zero, held original admission, PUT source/pipeline
close, EOF/error versus close, recovery ordering, copied/foreign receipts and
client destruction uncertainty. A second meaningful RED caught an originally
admitted processing HEAD left pending when terminal seal won admission; marking
that exact observation not-sent restored its original scope retirement without
any provider dispatch (RED 4.370 s, focused GREEN 4.421 s). Final 154 tests in
seven storage/read/PUT-supervision/TEXT/IMAGE/VIDEO lifecycle suites PASS
7.545 s with detectOpenHandles; TypeScript and Nest build PASS.
No SQL/provider/network checks were executed.

Root review reproduced a synchronous reentrant seal before the original returned promise was registered: RED1failed14passed15tests5.624s observed an early KNOWN_OPERATION_TASKS_SETTLED receipt while send remained pending. Original call entry is now registered before invoking work, held through the same actual task settlement, and included in the sealed join condition. No receipt can be issued in the synchronous registration gap. Focused observer/storage/read-transfer75tests3suites/detectOpenHandles PASS6.7s and typecheck. This receipt still excludes hidden transport sockets and whole-runtime quiet.
A synchronous transport that aborts and then throws also needs the foreground interruption promise observed before dispatch; otherwise the race is never installed. The root regression initially exposed an unhandled rejection. The original interruption promise now has an immediate rejection observer (without replacing its race/error). Observer/storage/read-transfer76tests3suites/detectOpenHandles PASS6.934s and types pass.
