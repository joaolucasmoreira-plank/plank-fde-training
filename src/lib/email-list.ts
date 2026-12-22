/**
 * Whether `email` matches an entry of `list`: the same address, or an
 * `@domain` entry for its exact domain (not its subdomains). Case-insensitive.
 */
export function emailListed(email: string, list: readonly string[]): boolean {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const domain = address.slice(at);
  return list.some((entry) => entry === address || entry === domain);
}
