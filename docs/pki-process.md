# Public key infrastructure – certificate management process (GS 1.5.14)

This is the process ZenithCore SIFMIS supports. It is to be agreed with the Ministry of Finance and the
national certification authority designated under Law 3/2014 on electronic transactions during inception.

## Certificates in scope

| Kind | Holder | Issued by | Kept where | Validity |
|---|---|---|---|---|
| Signing (user) | Every approver | National certification authority | Smart card or HSM (production); server, encrypted (demonstration) | 2 years |
| TLS (server) | SIFMIS web and API addresses, the CBS link | National or public CA | Load balancer / reverse proxy | 1 year |
| VPN | Regional Treasury offices, remote administrators | MoF network CA | VPN concentrators, user devices | 1–2 years |
| 802.1X (network) | Workstations and network devices in MoF buildings | MoF network CA | Devices | 2 years |
| Partner | Interfaces with mutual TLS (CBS, MoAD, partner systems) | Partner's CA | Integration gateway | As agreed |

## Steps

1. **Issue.** A user's signing key is created when they first sign; the certificate request goes to the
   certification authority, which issues the certificate (digital signature, non-repudiation). In the
   demonstration the SANDBOX authority issues it at once. Infrastructure certificates are requested by the
   unit responsible and registered in SIFMIS from their PEM.
2. **Use.** Every approval is signed (RSA-PSS, SHA-256) over the exact content decided; anyone with read
   access can verify it.
3. **Renew.** Administrators are notified 30, 14 and 7 days before an infrastructure certificate expires
   and see them in their calendar. The new certificate is registered and the old one marked replaced.
   Signing keys are rotated before their certificate expires.
4. **Revoke.** On compromise, a change of post or departure, a security administrator revokes the key
   (System › Certificates). The certificate is added to the revocation list (published at
   `/api/public/pki/crl.pem`); signatures made before the revocation remain valid; none can be made after.
5. **Review.** Each quarter the auditor reviews the certificate register with the access reviews.

## Roles

- **Security administrator (ADMIN):** registers, rotates and revokes; enables workstations.
- **Auditor:** reads the register and reviews.
- **Certification authority:** issues and publishes revocation lists for the certificates it issues.
