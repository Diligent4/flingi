/**
 * A Flingi setting from the environment: FLINGI_<name>, or the older PULSE_<name>
 * for deployments set up before the rename. An empty value counts as unset.
 */
export function setting(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  return process.env[`FLINGI_${name}`] || process.env[`PULSE_${name}`] || undefined;
}
