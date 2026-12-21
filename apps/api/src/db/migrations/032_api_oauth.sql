-- RFP 2.17.3: machine-to-machine access by OAuth 2.0 client credentials over mutually authenticated
-- TLS; secrets rotated (with an overlap so partners can switch without downtime).
ALTER TABLE api_clients ADD COLUMN key_version INT NOT NULL DEFAULT 1;
ALTER TABLE api_clients ADD COLUMN key_rotated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE api_clients ADD COLUMN previous_key_hash TEXT;
ALTER TABLE api_clients ADD COLUMN previous_valid_until TIMESTAMPTZ;
-- SHA-256 fingerprint of the partner's TLS client certificate (checked when mTLS is required)
ALTER TABLE api_clients ADD COLUMN cert_fingerprint TEXT;
