# Phase30 worker failure observations

Task002 remains remediate. Actual TEST run18 on432138b completed six native commands through NORMALIZE at14,206ms, then failed at NORMALIZED_VALIDATION at14,397ms. The worker failure record had WORKER_EXECUTION/uncertainfalse at14,201ms. Its original reason, remaining budget and validated C terminal were not captured. Do not relabel this as original15s expiry, codec rejection, or a C-buffer regression.

The whole-job elapsed clock begins in execute; preparation may already have consumed part of the immutable original budget. The existing exact-TEST API baseline, per-command closure and job-failure records now include signed remainingOriginalBudgetMs from their existing deadline. No deadline is reset or widened.

Worker failure records add a fixed source-site reason enum, remaining original deadline, exact expiry/cancellation booleans, existing bounded resource-sample count and validated terminal status/ok/root code/signal when already observed. No exception, path, SQL, nonce, input or process identifier is serialized. Missing terminal values remain null/NOT_OBSERVED. A non-finite observation clock produces no worker diagnostic.

DIAGNOSTIC_VIDEO_WORKER_TERMINAL is emitted at most once only after the existing complete C frame/identity/nonce/type/range checks. It explicitly says VALIDATED_C_TERMINAL_NOT_ORIGINAL_JOIN and originalClosureObserved=false. This is separate from first-failure observation and does not upgrade a failed profile or mint original closure. Existing original promise/FD/process/resource joins remain authoritative. Logger failures remain inert.

Portable regression first failed for missing budget/worker metadata(2RED);57tests in two targeted suites now pass, including preparation consuming750ms from the same5s fixture deadline, terminal code2 with positive remaining budget, retained original custody and logger throws. TypeScript passed before the final test-only additions; build/final Linux/fullCI/reproduction/independentreview/exact-sourceTEST remain required. The Linux whole-video modes assert validated terminal scope and budget fields alongside their unchanged actual original closure checks.

No C/pin, resource cap, command clock bridge, input validator, auth/SQL/ACL, provider or paid-tier change. Complete002 actual acceptance before003-006; observation days0;STOP before31.
