/** Settings that make a production start unsafe; the API refuses to start if any is found. */
export function unsafeSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== "production") return [];
  const problems: string[] = [];
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) problems.push("JWT_SECRET must be set to at least 32 characters");
  if (env.DEMO_MODE === "1") problems.push("DEMO_MODE must not be enabled");
  if (!env.MOAD_API_KEY) problems.push("MOAD_API_KEY must be set (the demo key is public)");
  if (!env.RECEIPT_SECRET) problems.push("RECEIPT_SECRET must be set");
  if (!env.SIGNING_SECRET || env.SIGNING_SECRET.length < 32) problems.push("SIGNING_SECRET must be set to at least 32 characters (protects the electronic-signature keys)");
  if (!env.TOTP_KEY || env.TOTP_KEY.length < 32) problems.push("TOTP_KEY must be set to at least 32 characters (encrypts the two-step sign-in keys)");
  // stage 9 (GS 1.5.3, 1.5.5, 1.5.13): the sandboxes' public defaults must not reach production
  if (env.SSO_ISSUER && /\/idp$/.test(env.SSO_ISSUER) && !env.SSO_CLIENT_SECRET) problems.push("SSO_CLIENT_SECRET must be set when single sign-on is configured");
  if (env.EDM_STORE_URL && (!env.EDM_STORE_KEY || env.EDM_STORE_KEY === "sandbox-store-key" || env.EDM_STORE_KEY.length < 24)) problems.push("EDM_STORE_KEY must be set to at least 24 characters (the content server's key)");
  for (const k of ["REFERENCE_API_KEY", "TRANSPARENCY_API_KEY", "BIOMETRIC_API_KEY", "PAYMENT_SYSTEM_API_KEY", "DEBT_SYSTEM_API_KEY", "MOAD_API_KEY"])
    if (env[k] && env[k]!.startsWith("zc-demo-")) problems.push(`${k} must not be a demonstration key`);
  return problems;
}
