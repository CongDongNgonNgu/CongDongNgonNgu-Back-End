# Public loopback TLS fixture

key.pem is an intentionally PUBLIC, disposable test-only private key. It must never be used for a service, deployment, identity or external endpoint. cert.pem is a self-signed test CA/server certificate for localhost/127.0.0.1 only. Created with existing Git OpenSSL: req -x509 -newkey rsa:2048 -sha256 -nodes -days3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1.

The parent test launches an isolated child with only PATH/SystemRoot/NODE_PATH plus this fixed NODE_EXTRA_CA_CERTS for its trusted case. The untrusted child has no extra CA and must reject this same certificate. No production API accepts a CA, servername, DNS callback or verification override. run.cjs binds only127.0.0.1 and has a15s fail watchdog. Actual request/socket close is distinct from outer child/server containment.
