# Phase30 declared upload header bounds

Native loopback HTTP reproduced a socket reset when a 65,537-byte TEXT request
reached the service's size preflight. Destroying the unread request prevented its
mapped HTTP 413 from reaching the caller in ordinary and controlled modes.

The controller now denies oversized declared text/plain and video/mp4 headers
using the existing frozen source caps before policy binding or application work.
Images and unsupported, case-varied or parameterized MIME strings retain the
existing global 4MiB header cap; downstream stored-format/MIME validation remains
mandatory for forwarded requests. Query, CSRF and header-shape checks retain
precedence. A known claimed MIME above its own cap receives 413 before any stored
MIME mismatch lookup. This is denial-only, not an upload or existence grant.

The superseded discard approach was never merged. Service/transport teardown,
body consumption, quotas, slots and provider custody are byte-identical to the
base implementation. No free denial-body drain or rate-accounting exception was
introduced. Existing valid-body spooling and admitted settlement paths are intact.

The native HTTP regression installs the real controller/service with mocked
custody and authorized SQL boundaries, and proves oversized header denial invokes
none of them. This local proof does not establish remote raw-boundary acceptance,
resource headroom or Phase30 completion. Current declaration/custody OVERLIMIT
support and remote acceptance remain separate work.
