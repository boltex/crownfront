// The base service still reads online.env if its accounts drop-in disappears.
// A fresh installation explicitly opts into private bootstrap behind Basic
// Auth. Opening the site pins accounts independently of the service override.
export function requireProductionAccounts(
  flags: { online?: boolean; accounts?: boolean }, env: NodeJS.ProcessEnv,
) {
  const access = env.CROWNFRONT_ACCESS;
  if (access !== undefined && access !== "private" && access !== "accounts") {
    throw new Error("Invalid CROWNFRONT_ACCESS setting.");
  }
  const required = access === "accounts" || (env.NODE_ENV === "production" && access !== "private");
  if (required && (!flags.online || !flags.accounts)) {
    throw new Error("Production requires --online --accounts. Check the account service configuration.");
  }
}
